import { OsiModelLayers } from '#lib/layers/osi';
import { makeLayer, attach } from '#lib/layers/define';
import { parseName, serializeName } from '#lib/layers/dnsLabel';
import { parseRdata, serializeRdata } from '#lib/layers/DNS';

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_AAAA = 28;
const TYPE_SRV = 33;
const TYPE_OPT = 41;
const TYPE_NSEC = 47;
const TYPE_ANY = 255;

const CLASS_IN = 1;
const CLASS_BITS = 0x7fff;
const TOP_BIT_OF_CLASS = 0x8000;

const TTL_OF_HOST_RECORDS = 120;
const TTL_OF_OTHER_RECORDS = 4500;

const QUESTION_TAIL_LENGTH = 4;
const RECORD_TAIL_LENGTH = 10;
const LONGEST_TXT_STRING = 255;
const TYPES_PER_WINDOW = 256;
const BITS_PER_BYTE = 8;
const HIGHEST_BIT_OF_BYTE = 0x80;

const BAD_MESSAGE = 'MDNS_BAD_MESSAGE';
const SECTION_NAMES = ['questions', 'answers', 'authority', 'additional'];

const malformed = (what) => {
  return new Error(`MDNS: ${what}`);
};

const isMalformedMessageError = (err) => {
  return err instanceof Error && (err.message.startsWith('MDNS:') || err.message.startsWith('DNS:'));
};

const readStrings = (rdata) => {
  const strings = [];
  let offset = 0;

  while (offset < rdata.length) {
    const length = rdata[offset];
    const end = offset + 1 + length;

    if (end > rdata.length) {
      throw malformed('TXT string out of bounds');
    }

    strings.push(rdata.subarray(offset + 1, end).toString('utf8'));
    offset = end;
  }

  return strings.filter((string) => string.length > 0);
};

const writeStrings = (strings) => {
  const list = Array.isArray(strings) ? strings : [strings];
  const parts = [];

  for (const string of list) {
    const bytes = Buffer.from(String(string), 'utf8');

    if (bytes.length > LONGEST_TXT_STRING) {
      throw malformed('TXT string longer than 255 bytes');
    }

    parts.push(Buffer.from([bytes.length]), bytes);
  }

  if (parts.length === 0) {
    return Buffer.from([0]);
  }

  return Buffer.concat(parts);
};

const readTypeBitmaps = (bitmaps) => {
  const types = [];
  let offset = 0;

  while (offset + 2 <= bitmaps.length) {
    const window = bitmaps[offset];
    const length = bitmaps[offset + 1];
    const bitmap = bitmaps.subarray(offset + 2, offset + 2 + length);

    if (bitmap.length < length) {
      throw malformed('NSEC bitmap out of bounds');
    }

    for (let bit = 0; bit < length * BITS_PER_BYTE; bit++) {
      const isSet = (bitmap[bit >> 3] & (HIGHEST_BIT_OF_BYTE >> (bit & 7))) !== 0;

      if (isSet) {
        types.push(window * TYPES_PER_WINDOW + bit);
      }
    }

    offset += 2 + length;
  }

  return types;
};

const writeTypeBitmaps = (types) => {
  const windows = new Map();

  for (const type of types) {
    const window = Math.floor(type / TYPES_PER_WINDOW);
    const bit = type % TYPES_PER_WINDOW;
    const bitmap = windows.get(window) ?? [];

    while (bitmap.length <= bit >> 3) {
      bitmap.push(0);
    }

    bitmap[bit >> 3] |= HIGHEST_BIT_OF_BYTE >> (bit & 7);
    windows.set(window, bitmap);
  }

  const parts = [];

  for (const window of [...windows.keys()].sort((a, b) => a - b)) {
    const bitmap = windows.get(window);

    parts.push(Buffer.from([window, bitmap.length, ...bitmap]));
  }

  return Buffer.concat(parts);
};

const readRdata = (message, type, offset, length) => {
  if (type === TYPE_TXT) {
    return readStrings(message.subarray(offset, offset + length));
  }

  if (type === TYPE_NSEC) {
    const { name, next } = parseName(message, offset);

    return {
      nextName: name,
      types: readTypeBitmaps(message.subarray(next, offset + length)),
    };
  }

  return parseRdata(message, type, offset, length);
};

const writeRdata = (type, rdata) => {
  if (type === TYPE_TXT) {
    return writeStrings(rdata ?? []);
  }

  if (type === TYPE_NSEC) {
    return Buffer.concat([serializeName(rdata.nextName), writeTypeBitmaps(rdata.types ?? [])]);
  }

  return serializeRdata(type, rdata);
};

const readQuestion = (message, offset) => {
  const { name, next } = parseName(message, offset);

  if (next + QUESTION_TAIL_LENGTH > message.length) {
    throw malformed('question truncated');
  }

  const classField = message.readUInt16BE(next + 2);

  const entry = {
    name,
    type: message.readUInt16BE(next),
    class: classField & CLASS_BITS,
    unicastResponse: (classField & TOP_BIT_OF_CLASS) !== 0,
  };

  return { entry, next: next + QUESTION_TAIL_LENGTH };
};

const readRecord = (message, offset) => {
  const { name, next } = parseName(message, offset);

  if (next + RECORD_TAIL_LENGTH > message.length) {
    throw malformed('record truncated');
  }

  const type = message.readUInt16BE(next);
  const classField = message.readUInt16BE(next + 2);
  const rdataLength = message.readUInt16BE(next + 8);
  const rdataOffset = next + RECORD_TAIL_LENGTH;
  const carriesFlag = type !== TYPE_OPT;

  if (rdataOffset + rdataLength > message.length) {
    throw malformed('record data truncated');
  }

  const entry = {
    name,
    type,
    class: carriesFlag ? classField & CLASS_BITS : classField,
    ttl: message.readUInt32BE(next + 4),
    cacheFlush: carriesFlag && (classField & TOP_BIT_OF_CLASS) !== 0,
    rdata: readRdata(message, type, rdataOffset, rdataLength),
  };

  return { entry, next: rdataOffset + rdataLength };
};

const writeQuestion = (question) => {
  const tail = Buffer.alloc(QUESTION_TAIL_LENGTH);
  const flag = question.unicastResponse ? TOP_BIT_OF_CLASS : 0;

  tail.writeUInt16BE(question.type ?? TYPE_ANY, 0);
  tail.writeUInt16BE((question.class ?? CLASS_IN) | flag, 2);

  return Buffer.concat([serializeName(question.name), tail]);
};

const writeRecord = (record) => {
  const rdata = writeRdata(record.type, record.rdata);
  const tail = Buffer.alloc(RECORD_TAIL_LENGTH);
  const flag = record.cacheFlush ? TOP_BIT_OF_CLASS : 0;

  tail.writeUInt16BE(record.type, 0);
  tail.writeUInt16BE((record.class ?? CLASS_IN) | flag, 2);
  tail.writeUInt32BE(record.ttl ?? TTL_OF_HOST_RECORDS, 4);
  tail.writeUInt16BE(rdata.length, 8);

  return Buffer.concat([serializeName(record.name), tail, rdata]);
};

const writeSections = (data) => {
  return Buffer.concat([
    ...(data.questions ?? []).map(writeQuestion),
    ...(data.answers ?? []).map(writeRecord),
    ...(data.authority ?? []).map(writeRecord),
    ...(data.additional ?? []).map(writeRecord),
  ]);
};

/**
 * A Multicast DNS message, RFC 6762: the names of the local network, asked and answered by the hosts themselves.
 * The header and the records are those of DNS. What differs is read and written here: the top bit of the class
 * (unicastResponse in a question, cacheFlush in a record), names in UTF-8, TXT as a list of strings, NSEC.
 * Names are written without compression and read with it.
 * @class
 * @implements {Layer}
 * @property {number} id - Zero in multicast messages.
 * @property {number} qr - 0 for a query, 1 for a response.
 * @property {number} aa - Authoritative answer, 1 in responses.
 * @property {number} tc - More known answers follow in the next message.
 * @property {Object[]} questions - List of { name, type, class, unicastResponse }.
 * @property {Object[]} answers - List of { name, type, class, ttl, cacheFlush, rdata }.
 * @property {Object[]} authority - Records a host proposes while probing for a name.
 * @property {Object[]} additional - Records sent along with the answers.
 * @property {string} error - MDNS_BAD_MESSAGE when the bytes stop being a message.
 */
const MDNS = (() => {
  const { Layer, proto, baseLength } = makeLayer('MDNS', `
    //@NE Multicast DNS, RFC 6762, with the service discovery of RFC 6763. The hosts of a link ask and answer for the names under .local themselves, on 224.0.0.251 and ff02::fb. Recognised under UDP on port 5353. The message is the one of DNS; the top bit of the class is unicastResponse in a question and cacheFlush in a record.
    struct MDNSHeader {
      // Identifier. 0 in multicast messages.
      uint16_t id;
      // Response code. Always 0.
      uint16_t rcode:4;
      uint16_t z:3;
      // Recursion available. Always 0.
      uint16_t ra:1;
      // Recursion desired. Always 0.
      uint16_t rd:1;
      // In a query: more known answers follow in another message.
      uint16_t tc:1;
      // Authoritative answer. 1 in a response by default.
      uint16_t aa:1;
      // Kind of query. Always 0.
      uint16_t opcode:4;
      // 0 for a query, 1 for a response.
      uint16_t qr:1;
      // Number of questions. Filled from the questions list.
      uint16_t qdCount;
      // Number of answers. Filled from the answers list.
      uint16_t anCount;
      // Number of authority records. Filled from the authority list.
      uint16_t nsCount;
      // Number of additional records. Filled from the additional list.
      uint16_t arCount;
    } __attribute__(packed);
  `, {
    osi: OsiModelLayers.Application,
    length: ($) => $._buf.length,
    toAlloc: () => baseLength,
  });

  Layer.toAlloc = (data) => {
    if (!data || Buffer.isBuffer(data)) {
      return baseLength;
    }

    return baseLength + writeSections(data).length;
  };

  proto.readSections = function() {
    const message = this._buf;
    const sections = { questions: [], answers: [], authority: [], additional: [], error: null };
    const counts = [this.qdCount, this.anCount, this.nsCount, this.arCount];
    let offset = baseLength;

    try {
      for (const [index, sectionName] of SECTION_NAMES.entries()) {
        const read = sectionName === 'questions' ? readQuestion : readRecord;

        for (let entryIndex = 0; entryIndex < counts[index]; entryIndex++) {
          const { entry, next } = read(message, offset);

          sections[sectionName].push(entry);
          offset = next;
        }
      }
    }
    catch (err) {
      if (!isMalformedMessageError(err)) {
        throw err;
      }

      sections.error = BAD_MESSAGE;
    }

    return sections;
  };

  for (const fieldName of [...SECTION_NAMES, 'error']) {
    attach.virtualField(proto, fieldName, {
      get() {
        return this.readSections()[fieldName];
      },
    });
  }

  const mergeHeader = proto.merge;

  proto.merge = function(data) {
    if (data == null) {
      return;
    }

    if (Buffer.isBuffer(data)) {
      mergeHeader.call(this, data);
      return;
    }

    const { questions, answers, authority, additional, error, ...header } = data;

    mergeHeader.call(this, header);

    this.qdCount = questions?.length ?? header.qdCount ?? 0;
    this.anCount = answers?.length ?? header.anCount ?? 0;
    this.nsCount = authority?.length ?? header.nsCount ?? 0;
    this.arCount = additional?.length ?? header.arCount ?? 0;

    writeSections(data).copy(this._buf, baseLength);
  };

  const headerToObject = proto.toObject;

  proto.toObject = function() {
    return { ...headerToObject.call(this), ...this.readSections() };
  };

  attach.defaults(proto, {
    id: 0,
    qr: 0,
    opcode: 0,
    aa: ($) => $.qr,
  });

  return Layer;
})();

attach.docs(MDNS, {
  fields: {
    questions: 'List of { name, type, class, unicastResponse }. unicastResponse asks for the answer to come back to the asker alone.',
    answers: 'List of { name, type, class, ttl, cacheFlush, rdata }. cacheFlush tells the listeners to drop what they knew under that name.',
    authority: 'Records a host proposes while it probes for a name.',
    additional: 'Records sent along with the answers, such as the SRV, TXT and addresses of a service.',
    error: 'Read only: MDNS_BAD_MESSAGE when the bytes stop being a message, the lists then hold what was read before.',
  },
  constants: [
    {
      title: 'Where the messages go',
      values: {
        PORT: 5353,
        ADDRESS_IPV4: '224.0.0.251',
        ADDRESS_IPV6: 'ff02::fb',
        HOP_LIMIT: 255,
      },
    },
    {
      title: 'Names',
      field: 'questions[].name',
      values: {
        DOMAIN: 'local',
        ALL_SERVICES: '_services._dns-sd._udp.local',
      },
    },
    {
      title: 'Record types',
      field: 'questions[].type',
      values: {
        TYPE_A,
        TYPE_PTR,
        TYPE_TXT,
        TYPE_AAAA,
        TYPE_SRV,
        TYPE_NSEC,
        TYPE_ANY,
      },
    },
    {
      title: 'Classes',
      field: 'questions[].class',
      values: {
        CLASS_IN,
      },
    },
    {
      title: 'Lifetimes in seconds',
      field: 'answers[].ttl',
      values: {
        TTL_OF_HOST_RECORDS,
        TTL_OF_OTHER_RECORDS,
        TTL_GOODBYE: 0,
      },
    },
  ],
  example: "wire.packet().ipv4({ dst: mdns.ADDRESS_IPV4, ttl: mdns.HOP_LIMIT }).udp({ src: mdns.PORT, dst: mdns.PORT }).mdns({ questions: [{ name: mdns.ALL_SERVICES, type: mdns.TYPE_PTR }] })",
});

export { MDNS };
export default { MDNS };
