import { OsiModelLayers } from '#lib/layers/osi';
import { makeLayer, attach, constantsFrom } from '#lib/layers/define';
import { HandshakeTypes, ExtensionTypes, handshakeMessagesFrom } from '#lib/layers/tlsHandshake';
import { session } from '#lib/tlsSession';

const EMPTY = Buffer.alloc(0);
const RECORD_HEADER_LENGTH = 5;
const VERSION_OFFSET = 1;
const LENGTH_OFFSET = 3;
const LONGEST_FRAGMENT = 2 ** 14 + 2048;
const VERSION_MAJOR = 3;
const NEWEST_VERSION_MINOR = 4;
const ALERT_LENGTH = 2;
const BAD_RECORD = 'TLS_BAD_RECORD';
const READER_CLOSED = 'TLS_READER_CLOSED';

const ContentTypes = {
  ChangeCipherSpec: 20,
  Alert: 21,
  Handshake: 22,
  ApplicationData: 23,
  Heartbeat: 24,
};

const Versions = {
  SSL_3_0: 0x0300,
  TLS_1_0: 0x0301,
  TLS_1_1: 0x0302,
  TLS_1_2: 0x0303,
  TLS_1_3: 0x0304,
};

const knownContentTypes = new Set(Object.values(ContentTypes));

const startsRecord = (bytes) => {
  if (bytes.length < RECORD_HEADER_LENGTH) {
    return false;
  }

  return knownContentTypes.has(bytes[0])
    && bytes[VERSION_OFFSET] === VERSION_MAJOR
    && bytes[VERSION_OFFSET + 1] <= NEWEST_VERSION_MINOR
    && bytes.readUInt16BE(LENGTH_OFFSET) <= LONGEST_FRAGMENT;
};

const alertFrom = (fragment) => {
  if (fragment.length !== ALERT_LENGTH) {
    return null;
  }

  return { level: fragment[0], description: fragment[1] };
};

const recordFrom = (bytes, isProtected) => {
  const type = bytes[0];
  const fragment = bytes.subarray(RECORD_HEADER_LENGTH);
  const handshake = type === ContentTypes.Handshake && !isProtected ? handshakeMessagesFrom(fragment) : [];
  const alert = type === ContentTypes.Alert && !isProtected ? alertFrom(fragment) : null;

  return {
    type,
    version: bytes.readUInt16BE(VERSION_OFFSET),
    length: fragment.length,
    fragment,
    handshake,
    alert,
  };
};

/**
 * One direction of a TLS connection, cut into records. It keeps the bytes of a record that has not ended yet
 * between the calls of read, so a record may arrive in as many pieces as the segments it was sent in.
 * @class
 * @property {Buffer} pending - The bytes of the record that has not ended yet.
 * @property {boolean} isProtected - Whether a ChangeCipherSpec has passed: what follows it is encrypted.
 * @property {string} error - TLS_BAD_RECORD when the bytes stop being records.
 */
class RecordReader {
  constructor() {
    this.pending = EMPTY;
    this.isProtected = false;
    this.error = null;
  }

  read(segment) {
    const records = [];

    if (this.error !== null) {
      return records;
    }

    let unread = this.pending.length === 0 ? segment : Buffer.concat([this.pending, segment]);

    while (unread.length >= RECORD_HEADER_LENGTH) {
      if (!startsRecord(unread)) {
        this.error = BAD_RECORD;
        unread = EMPTY;
        break;
      }

      const recordLength = RECORD_HEADER_LENGTH + unread.readUInt16BE(LENGTH_OFFSET);

      if (unread.length < recordLength) {
        break;
      }

      const record = recordFrom(unread.subarray(0, recordLength), this.isProtected);

      if (record.type === ContentTypes.ChangeCipherSpec) {
        this.isProtected = true;
      }

      records.push(record);
      unread = unread.subarray(recordLength);
    }

    this.pending = unread;

    return records;
  }

  close() {
    this.pending = EMPTY;
    this.error = this.error ?? READER_CLOSED;
  }
}

/**
 * The TLS record layer in one TCP segment.
 * Alone, a segment tells the records that fit in it. Read by a session (tls.session().read(packet)), the segments of a
 * connection continue each other, and records come out whole. The handshake is readable until the keys are agreed on:
 * the hello messages with the server name, the offered versions and cipher suites. What follows is encrypted, and only
 * a session that takes part in the conversation (tls.session({ serverName })) reads it.
 * @class
 * @implements {Layer}
 * @property {number} type - Content type of the record the segment starts with.
 * @property {number} version - Protocol version in the header of that record.
 * @property {number} fragmentLength - Length of the fragment of that record.
 * @property {Buffer} fragment - The part of that fragment carried by this segment.
 * @property {boolean} startsRecord - Whether the segment starts with the header of a record.
 * @property {Object[]} records - The records that end in this segment.
 * @property {string} error - TLS_BAD_RECORD when the bytes stop being records.
 */
const TLS = (() => {
  const { Layer, proto, baseLength } = makeLayer('TLS', `
    //@NE Transport Layer Security, the record layer, RFC 8446 and RFC 5246. Recognised under TCP on any port by the header of a record. A segment alone tells the records that fit in it. Records in several segments are read by a session, which owns the state: tls.session().read(packet). A session with a role, tls.session({ serverName }) or tls.session({ isServer: true, key, cert }), takes part in the conversation: OpenSSL of Node.js does the handshake and the encryption.
    struct TLSHeader {
      // Content type of the record, one of tls.TYPE_*. tls.TYPE_APPLICATION_DATA by default.
      uint8_t type;
      // Protocol version of the record, one of tls.VERSION_*. tls.VERSION_TLS_1_2 by default, as TLS 1.3 writes it too.
      uint16_t version;
      // Length of the fragment. Filled automatically.
      uint16_t fragmentLength;
    } __attribute__((packed));
  `, {
    osi: OsiModelLayers.Presentation,
    length: (self) => self._buf.length,
    toAlloc: (data) => baseLength + (data?.fragment?.length ?? 0),
  });

  Layer.spansSegments = true;
  Layer.namespace = { session };

  Layer.recognises = (payload) => {
    return startsRecord(payload);
  };

  proto.segment = function segment() {
    return this._buf.subarray(0, this.length);
  };

  proto.parsed = function parsed() {
    if (this.read === undefined) {
      const reader = new RecordReader();
      const records = reader.read(this.segment());

      this.read = { records, startsRecord: startsRecord(this.segment()), error: reader.error };
    }

    return this.read;
  };

  proto.continueStream = function continueStream(flow, state) {
    if (flow.context === null) {
      flow.context = new RecordReader();
    }

    const continuesRecord = flow.context.pending.length > 0;
    const records = flow.context.read(this.segment());

    this.read = { records, startsRecord: !continuesRecord && flow.context.error === null, error: flow.context.error };

    if (flow.context.error !== null) {
      state.forget(flow.key);
    }
  };

  const mergeHeader = proto.merge;

  proto.merge = function merge(data) {
    if (Buffer.isBuffer(data)) {
      mergeHeader.call(this, data);
      return;
    }

    const { fragment = EMPTY, ...header } = data;

    mergeHeader.call(this, header);
    Buffer.from(fragment).copy(this._buf, baseLength);
    this.read = undefined;
  };

  attach.virtualField(proto, 'fragment', {
    get() {
      return this._buf.subarray(baseLength, Math.min(this._buf.length, baseLength + this.fragmentLength));
    },
  });

  for (const field of ['startsRecord', 'records', 'error']) {
    attach.virtualField(proto, field, {
      get() {
        return this.parsed()[field];
      },
    });
  }

  attach.toObjectExtras(proto, ['fragment', 'startsRecord', 'records', 'error']);

  attach.defaults(proto, {
    type: ContentTypes.ApplicationData,
    version: Versions.TLS_1_2,
    fragmentLength: ($) => $._buf.length - baseLength,
  });

  return Layer;
})();

attach.docs(TLS, {
  fields: {
    fragment: 'Buffer with what the record carries: handshake messages, an alert, or encrypted bytes.',
    startsRecord: 'Read only: the segment starts with the header of a record. False for a segment that continues the record of the previous one, where type, version and fragmentLength are not a header.',
    records: 'Read only: the records that end in this segment, each with type, version, length, fragment, handshake (the readable messages: type, length, body, and for the hello messages version, random, sessionId, cipherSuites or cipherSuite, extensions, serverName, alpn, versions) and alert ({ level, description }).',
    error: 'Read only: TLS_BAD_RECORD when the bytes stop being records.',
  },
  constants: [
    {
      title: 'Ports',
      values: {
        PORT: 443,
      },
    },
    {
      title: 'Content types',
      field: 'type',
      values: constantsFrom(ContentTypes, { prefix: 'TYPE_' }),
    },
    {
      title: 'Versions',
      field: 'version',
      values: constantsFrom(Versions, { prefix: 'VERSION_' }),
    },
    {
      title: 'Handshake messages',
      field: 'records[].handshake[].type',
      values: constantsFrom(HandshakeTypes, { prefix: 'HANDSHAKE_' }),
    },
    {
      title: 'Extensions',
      field: 'records[].handshake[].extensions[].type',
      values: constantsFrom(ExtensionTypes, { prefix: 'EXTENSION_' }),
    },
    {
      title: 'Alert levels',
      field: 'records[].alert.level',
      values: {
        ALERT_WARNING: 1,
        ALERT_FATAL: 2,
      },
    },
    {
      title: 'Alert descriptions',
      field: 'records[].alert.description',
      values: {
        ALERT_CLOSE_NOTIFY: 0,
        ALERT_UNEXPECTED_MESSAGE: 10,
        ALERT_BAD_RECORD_MAC: 20,
        ALERT_HANDSHAKE_FAILURE: 40,
        ALERT_BAD_CERTIFICATE: 42,
        ALERT_CERTIFICATE_EXPIRED: 45,
        ALERT_UNKNOWN_CA: 48,
        ALERT_PROTOCOL_VERSION: 70,
        ALERT_UNRECOGNIZED_NAME: 112,
        ALERT_NO_APPLICATION_PROTOCOL: 120,
      },
    },
  ],
  example: "wire.filter().tcp({ port: tls.PORT }).tls({ type: tls.TYPE_HANDSHAKE })",
});

export { TLS, RecordReader };
export default { TLS };
