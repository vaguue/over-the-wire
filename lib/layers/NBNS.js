import { OsiModelLayers } from '#lib/layers/osi';
import { makeLayer, attach } from '#lib/layers/define';
import { parseName } from '#lib/layers/dnsLabel';
import { macToString, macFromString } from '#lib/layers/mac';
import { randomUint16 } from '#lib/random';

const TYPE_NB = 0x20;
const TYPE_NBSTAT = 0x21;
const CLASS_IN = 1;
const ANY_NAME = '*';

const NAME_LENGTH = 15;
const RAW_NAME_LENGTH = 16;
const ENCODED_NAME_LENGTH = 32;
const ENCODED_NAME = /^[A-P]{32}$/;
const FIRST_LETTER = 0x41;
const LOW_HALF = 0x0f;
const PADDING_OF_NAMES = ' ';
const PADDING_OF_ANY_NAME = '\0';
const PADDING_AT_THE_END = /[\0 ]+$/;

const QUESTION_TAIL_LENGTH = 4;
const RECORD_TAIL_LENGTH = 10;
const ADDRESS_ENTRY_LENGTH = 6;
const STATUS_ENTRY_LENGTH = 18;
const HARDWARE_ADDRESS_LENGTH = 6;
const STATISTICS_LENGTH = 46;
const UNKNOWN_HARDWARE_ADDRESS = '00:00:00:00:00:00';

const GROUP_FLAG = 0x8000;
const NODE_TYPE_BITS = 0x6000;
const NODE_TYPE_SHIFT = 13;
const ACTIVE_FLAG = 0x0400;

const BAD_MESSAGE = 'NBNS_BAD_MESSAGE';
const SECTION_NAMES = ['questions', 'answers', 'authority', 'additional'];

const malformed = (what) => {
  return new Error(`NBNS: ${what}`);
};

const isMalformedMessageError = (err) => {
  return err instanceof Error && (err.message.startsWith('NBNS:') || err.message.startsWith('DNS:'));
};

const rawName = (name, suffix) => {
  const raw = Buffer.alloc(RAW_NAME_LENGTH);
  const padding = name === ANY_NAME ? PADDING_OF_ANY_NAME : PADDING_OF_NAMES;
  const text = String(name).toUpperCase().padEnd(NAME_LENGTH, padding);

  if (Buffer.byteLength(text, 'latin1') > NAME_LENGTH) {
    throw malformed('name longer than 15 bytes');
  }

  raw.write(text, 0, NAME_LENGTH, 'latin1');
  raw[NAME_LENGTH] = suffix ?? 0;

  return raw;
};

const nameOfRaw = (raw) => {
  return {
    name: raw.latin1Slice(0, NAME_LENGTH).replace(PADDING_AT_THE_END, ''),
    suffix: raw[NAME_LENGTH],
  };
};

const writeName = ({ name, suffix }) => {
  const raw = rawName(name, suffix);
  const encoded = Buffer.alloc(ENCODED_NAME_LENGTH + 2);

  encoded[0] = ENCODED_NAME_LENGTH;

  for (const [index, byte] of raw.entries()) {
    encoded[1 + index * 2] = FIRST_LETTER + (byte >> 4);
    encoded[2 + index * 2] = FIRST_LETTER + (byte & LOW_HALF);
  }

  return encoded;
};

const readName = (message, offset) => {
  const { name, next } = parseName(message, offset);
  const encoded = name.slice(0, ENCODED_NAME_LENGTH);

  if (!ENCODED_NAME.test(encoded)) {
    throw malformed('name is not a NetBIOS name');
  }

  const raw = Buffer.alloc(RAW_NAME_LENGTH);

  for (let index = 0; index < RAW_NAME_LENGTH; index++) {
    const high = encoded.charCodeAt(index * 2) - FIRST_LETTER;
    const low = encoded.charCodeAt(index * 2 + 1) - FIRST_LETTER;

    raw[index] = (high << 4) | low;
  }

  return { ...nameOfRaw(raw), next };
};

const readAddresses = (rdata) => {
  const addresses = [];

  for (let offset = 0; offset + ADDRESS_ENTRY_LENGTH <= rdata.length; offset += ADDRESS_ENTRY_LENGTH) {
    const flags = rdata.readUInt16BE(offset);

    addresses.push({
      address: [...rdata.subarray(offset + 2, offset + ADDRESS_ENTRY_LENGTH)].join('.'),
      group: (flags & GROUP_FLAG) !== 0,
      nodeType: (flags & NODE_TYPE_BITS) >> NODE_TYPE_SHIFT,
    });
  }

  return addresses;
};

const writeAddresses = (addresses) => {
  const rdata = Buffer.alloc(addresses.length * ADDRESS_ENTRY_LENGTH);

  for (const [index, { address, group = false, nodeType = 0 }] of addresses.entries()) {
    const offset = index * ADDRESS_ENTRY_LENGTH;

    rdata.writeUInt16BE((group ? GROUP_FLAG : 0) | (nodeType << NODE_TYPE_SHIFT), offset);
    Buffer.from(address.split('.').map(Number)).copy(rdata, offset + 2);
  }

  return rdata;
};

const readStatus = (rdata) => {
  if (rdata.length < 1) {
    throw malformed('node status truncated');
  }

  const count = rdata[0];
  const names = [];
  const afterNames = 1 + count * STATUS_ENTRY_LENGTH;

  if (afterNames > rdata.length) {
    throw malformed('node status names truncated');
  }

  for (let index = 0; index < count; index++) {
    const offset = 1 + index * STATUS_ENTRY_LENGTH;
    const flags = rdata.readUInt16BE(offset + RAW_NAME_LENGTH);

    names.push({
      ...nameOfRaw(rdata.subarray(offset, offset + RAW_NAME_LENGTH)),
      group: (flags & GROUP_FLAG) !== 0,
      active: (flags & ACTIVE_FLAG) !== 0,
    });
  }

  const hasHardwareAddress = afterNames + HARDWARE_ADDRESS_LENGTH <= rdata.length;

  return {
    names,
    hardwareAddress: hasHardwareAddress ? macToString(rdata.subarray(afterNames, afterNames + HARDWARE_ADDRESS_LENGTH)) : null,
  };
};

const writeStatus = ({ names = [], hardwareAddress = UNKNOWN_HARDWARE_ADDRESS }) => {
  const afterNames = 1 + names.length * STATUS_ENTRY_LENGTH;
  const rdata = Buffer.alloc(afterNames + STATISTICS_LENGTH);

  rdata[0] = names.length;

  for (const [index, { name, suffix, group = false, active = true }] of names.entries()) {
    const offset = 1 + index * STATUS_ENTRY_LENGTH;

    rawName(name, suffix).copy(rdata, offset);
    rdata.writeUInt16BE((group ? GROUP_FLAG : 0) | (active ? ACTIVE_FLAG : 0), offset + RAW_NAME_LENGTH);
  }

  macFromString(hardwareAddress ?? UNKNOWN_HARDWARE_ADDRESS).copy(rdata, afterNames);

  return rdata;
};

const readRdata = (type, rdata) => {
  if (type === TYPE_NB) {
    return readAddresses(rdata);
  }

  if (type === TYPE_NBSTAT) {
    return readStatus(rdata);
  }

  return rdata;
};

const writeRdata = (type, rdata) => {
  if (Buffer.isBuffer(rdata)) {
    return rdata;
  }

  if (type === TYPE_NB) {
    return writeAddresses(rdata ?? []);
  }

  if (type === TYPE_NBSTAT) {
    return writeStatus(rdata ?? {});
  }

  return Buffer.from(rdata ?? []);
};

const readQuestion = (message, offset) => {
  const { name, suffix, next } = readName(message, offset);

  if (next + QUESTION_TAIL_LENGTH > message.length) {
    throw malformed('question truncated');
  }

  const entry = {
    name,
    suffix,
    type: message.readUInt16BE(next),
    class: message.readUInt16BE(next + 2),
  };

  return { entry, next: next + QUESTION_TAIL_LENGTH };
};

const readRecord = (message, offset) => {
  const { name, suffix, next } = readName(message, offset);

  if (next + RECORD_TAIL_LENGTH > message.length) {
    throw malformed('record truncated');
  }

  const type = message.readUInt16BE(next);
  const rdataLength = message.readUInt16BE(next + 8);
  const rdataOffset = next + RECORD_TAIL_LENGTH;

  if (rdataOffset + rdataLength > message.length) {
    throw malformed('record data truncated');
  }

  const entry = {
    name,
    suffix,
    type,
    class: message.readUInt16BE(next + 2),
    ttl: message.readUInt32BE(next + 4),
    rdata: readRdata(type, message.subarray(rdataOffset, rdataOffset + rdataLength)),
  };

  return { entry, next: rdataOffset + rdataLength };
};

const writeQuestion = (question) => {
  const tail = Buffer.alloc(QUESTION_TAIL_LENGTH);

  tail.writeUInt16BE(question.type ?? TYPE_NB, 0);
  tail.writeUInt16BE(question.class ?? CLASS_IN, 2);

  return Buffer.concat([writeName(question), tail]);
};

const writeRecord = (record) => {
  const rdata = writeRdata(record.type, record.rdata);
  const tail = Buffer.alloc(RECORD_TAIL_LENGTH);

  tail.writeUInt16BE(record.type, 0);
  tail.writeUInt16BE(record.class ?? CLASS_IN, 2);
  tail.writeUInt32BE(record.ttl ?? 0, 4);
  tail.writeUInt16BE(rdata.length, 8);

  return Buffer.concat([writeName(record), tail, rdata]);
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
 * A NetBIOS Name Service message, RFC 1002: the names of Windows machines and of Samba, asked over UDP on port 137.
 * The header is the one of DNS with a broadcast flag. A name is 15 bytes and a suffix that tells what the name is for,
 * written as 32 letters. An NB record carries addresses, an NBSTAT record the names of the node and its hardware address.
 * The scope of a name is skipped when read and never written.
 * @class
 * @implements {Layer}
 * @property {number} id - Identifier shared by a query and its response.
 * @property {number} qr - 0 for a query, 1 for a response.
 * @property {number} broadcast - 1 when the message was sent to everyone on the link.
 * @property {Object[]} questions - List of { name, suffix, type, class }.
 * @property {Object[]} answers - List of { name, suffix, type, class, ttl, rdata }.
 * @property {Object[]} authority - Records of the authority section.
 * @property {Object[]} additional - Records of the additional section.
 * @property {string} error - NBNS_BAD_MESSAGE when the bytes stop being a message.
 */
const NBNS = (() => {
  const { Layer, proto, baseLength } = makeLayer('NBNS', `
    //@NE NetBIOS Name Service, RFC 1001 and RFC 1002. Windows machines and Samba tell their names, their workgroup and their hardware address when asked. Recognised under UDP on port 137. A name is up to 15 characters and a suffix that tells what the name is for.
    struct NBNSHeader {
      // Identifier shared by a query and its response. Random when awaited.
      uint16_t id;
      // Response code. 0 when the name was found.
      uint16_t rcode:4;
      // 1 when the message was sent to everyone on the link, 0 when it went to one node.
      uint16_t broadcast:1;
      uint16_t z:2;
      // Recursion available: the answering node is a name server.
      uint16_t ra:1;
      // Recursion desired. 1 in a broadcast name query, 0 in a node status query.
      uint16_t rd:1;
      // The message was truncated.
      uint16_t tc:1;
      // Authoritative answer. 1 in a response by default.
      uint16_t aa:1;
      // Kind of message, nbns.OPCODE_QUERY by default.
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
    qr: 0,
    opcode: 0,
    aa: ($) => $.qr,
  });

  attach.whenAwaited(Layer, (data) => {
    if (data.id === undefined) {
      data.id = randomUint16();
    }
  });

  return Layer;
})();

attach.docs(NBNS, {
  fields: {
    questions: 'List of { name, suffix, type, class }. The name * with nbns.TYPE_NBSTAT asks a node for all of its names.',
    answers: 'List of { name, suffix, type, class, ttl, rdata }. rdata of nbns.TYPE_NB is a list of { address, group, nodeType }, of nbns.TYPE_NBSTAT it is { names, hardwareAddress } with names as a list of { name, suffix, group, active }.',
    authority: 'Records of the authority section.',
    additional: 'Records of the additional section.',
    error: 'Read only: NBNS_BAD_MESSAGE when the bytes stop being a message, the lists then hold what was read before.',
  },
  constants: [
    {
      title: 'Where the messages go',
      values: {
        PORT: 137,
      },
    },
    {
      title: 'Names',
      field: 'questions[].name',
      values: {
        ANY_NAME,
      },
    },
    {
      title: 'What a name is for',
      field: 'questions[].suffix',
      values: {
        SUFFIX_WORKSTATION: 0x00,
        SUFFIX_MESSENGER: 0x03,
        SUFFIX_DOMAIN_MASTER_BROWSER: 0x1b,
        SUFFIX_MASTER_BROWSER: 0x1d,
        SUFFIX_BROWSER_ELECTION: 0x1e,
        SUFFIX_FILE_SERVER: 0x20,
      },
    },
    {
      title: 'Record types',
      field: 'questions[].type',
      values: {
        TYPE_NB,
        TYPE_NBSTAT,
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
      title: 'Directions',
      field: 'qr',
      values: {
        QUERY: 0,
        RESPONSE: 1,
      },
    },
    {
      title: 'Operations',
      field: 'opcode',
      values: {
        OPCODE_QUERY: 0,
        OPCODE_REGISTRATION: 5,
        OPCODE_RELEASE: 6,
        OPCODE_WACK: 7,
        OPCODE_REFRESH: 8,
      },
    },
  ],
  example: "wire.packet().ipv4({ dst: '192.168.1.20' }).udp({ dst: nbns.PORT }).nbns({ questions: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT }] })",
});

export { NBNS };
export default { NBNS };
