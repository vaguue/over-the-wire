import { OsiModelLayers } from '#lib/layers/osi';
import { makeLayer, attach } from '#lib/layers/define';
import { parseName, serializeName } from '#lib/layers/dnsLabel';
import { parseRdata, serializeRdata } from '#lib/layers/DNS';
import { randomUint16 } from '#lib/random';

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_AAAA = 28;
const TYPE_ANY = 255;
const CLASS_IN = 1;
const TTL_OF_ANSWERS = 30;

const QUESTION_TAIL_LENGTH = 4;
const RECORD_TAIL_LENGTH = 10;

const BAD_MESSAGE = 'LLMNR_BAD_MESSAGE';
const SECTION_NAMES = ['questions', 'answers', 'authority', 'additional'];

const malformed = (what) => {
  return new Error(`LLMNR: ${what}`);
};

const isMalformedMessageError = (err) => {
  return err instanceof Error && (err.message.startsWith('LLMNR:') || err.message.startsWith('DNS:'));
};

const readQuestion = (message, offset) => {
  const { name, next } = parseName(message, offset);

  if (next + QUESTION_TAIL_LENGTH > message.length) {
    throw malformed('question truncated');
  }

  const entry = {
    name,
    type: message.readUInt16BE(next),
    class: message.readUInt16BE(next + 2),
  };

  return { entry, next: next + QUESTION_TAIL_LENGTH };
};

const readRecord = (message, offset) => {
  const { name, next } = parseName(message, offset);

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
    type,
    class: message.readUInt16BE(next + 2),
    ttl: message.readUInt32BE(next + 4),
    rdata: parseRdata(message, type, rdataOffset, rdataLength),
  };

  return { entry, next: rdataOffset + rdataLength };
};

const writeQuestion = (question) => {
  const tail = Buffer.alloc(QUESTION_TAIL_LENGTH);

  tail.writeUInt16BE(question.type ?? TYPE_A, 0);
  tail.writeUInt16BE(question.class ?? CLASS_IN, 2);

  return Buffer.concat([serializeName(question.name), tail]);
};

const writeRecord = (record) => {
  const rdata = serializeRdata(record.type, record.rdata);
  const tail = Buffer.alloc(RECORD_TAIL_LENGTH);

  tail.writeUInt16BE(record.type, 0);
  tail.writeUInt16BE(record.class ?? CLASS_IN, 2);
  tail.writeUInt32BE(record.ttl ?? TTL_OF_ANSWERS, 4);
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
 * A Link-Local Multicast Name Resolution message, RFC 4795: the names of the machines of a link, mostly Windows,
 * asked on 224.0.0.252 and ff02::1:3 and answered by the machine that has the name. The message is the one of DNS;
 * the flags differ: c for a conflict, t for a tentative name. Names are written without compression and read with it.
 * @class
 * @implements {Layer}
 * @property {number} id - Identifier shared by a query and its response.
 * @property {number} qr - 0 for a query, 1 for a response.
 * @property {number} c - The name is claimed by more than one machine.
 * @property {number} t - The answering machine has not finished checking that the name is its own.
 * @property {Object[]} questions - List of { name, type, class }.
 * @property {Object[]} answers - List of { name, type, class, ttl, rdata }.
 * @property {Object[]} authority - Records of the authority section.
 * @property {Object[]} additional - Records of the additional section.
 * @property {string} error - LLMNR_BAD_MESSAGE when the bytes stop being a message.
 */
const LLMNR = (() => {
  const { Layer, proto, baseLength } = makeLayer('LLMNR', `
    //@NE Link-Local Multicast Name Resolution, RFC 4795. The machines of a link, mostly Windows, answer for their own name and their own addresses on 224.0.0.252 and ff02::1:3. Recognised under UDP on port 5355. The message is the one of DNS with other flags.
    struct LLMNRHeader {
      // Identifier shared by a query and its response. Random when awaited.
      uint16_t id;
      // Response code. 0 when the name was found.
      uint16_t rcode:4;
      uint16_t z:4;
      // Tentative: the answering machine has not finished checking that the name is its own.
      uint16_t t:1;
      // The message was truncated.
      uint16_t tc:1;
      // Conflict: the name is claimed by more than one machine.
      uint16_t c:1;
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
    qr: 0,
    opcode: 0,
  });

  attach.whenAwaited(Layer, (data) => {
    if (data.id === undefined) {
      data.id = randomUint16();
    }
  });

  return Layer;
})();

attach.docs(LLMNR, {
  fields: {
    questions: 'List of { name, type, class }. A machine answers for its own name, and for the in-addr.arpa or ip6.arpa name of its own address.',
    answers: 'List of { name, type, class, ttl, rdata }.',
    authority: 'Records of the authority section.',
    additional: 'Records of the additional section.',
    error: 'Read only: LLMNR_BAD_MESSAGE when the bytes stop being a message, the lists then hold what was read before.',
  },
  constants: [
    {
      title: 'Where the messages go',
      values: {
        PORT: 5355,
        ADDRESS_IPV4: '224.0.0.252',
        ADDRESS_IPV6: 'ff02::1:3',
      },
    },
    {
      title: 'Record types',
      field: 'questions[].type',
      values: {
        TYPE_A,
        TYPE_PTR,
        TYPE_AAAA,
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
      title: 'Directions',
      field: 'qr',
      values: {
        QUERY: 0,
        RESPONSE: 1,
      },
    },
    {
      title: 'Lifetimes in seconds',
      field: 'answers[].ttl',
      values: {
        TTL_OF_ANSWERS,
      },
    },
  ],
  example: "wire.packet().ipv4({ dst: llmnr.ADDRESS_IPV4 }).udp({ dst: llmnr.PORT }).llmnr({ questions: [{ name: 'desktop', type: llmnr.TYPE_A }] })",
});

export { LLMNR };
export default { LLMNR };
