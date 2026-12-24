import { OsiModelLayers } from '#lib/layers/osi';
import { makeLayer, attach } from '#lib/layers/define';

const PORT = 1900;
const ADDRESS_IPV4 = '239.255.255.250';
const ADDRESS_IPV6 = 'ff02::c';
const METHOD_SEARCH = 'M-SEARCH';
const METHOD_NOTIFY = 'NOTIFY';
const SEARCH_ALL = 'ssdp:all';
const DISCOVER = '"ssdp:discover"';
const SECONDS_TO_ANSWER_WITHIN = 1;

const LINE_END = '\r\n';
const VERSION = '1.1';
const ANY_TARGET = '*';
const STATUS_OK = 200;
const REASON_OK = 'OK';
const REQUEST_LINE = /^([A-Z-]+) (\S+) HTTP\/(\d\.\d)$/;
const STATUS_LINE = /^HTTP\/(\d\.\d) (\d{3})(?: (.*))?$/;
const NAME_END = ':';
const BAD_MESSAGE = 'SSDP_BAD_MESSAGE';
const READ_FIELDS = ['isRequest', 'method', 'target', 'status', 'reason', 'version', 'headers', 'error'];

const HEADERS_OF_METHOD = {
  [METHOD_SEARCH]: {
    host: `${ADDRESS_IPV4}:${PORT}`,
    man: DISCOVER,
    mx: SECONDS_TO_ANSWER_WITHIN,
    st: SEARCH_ALL,
  },
  [METHOD_NOTIFY]: {
    host: `${ADDRESS_IPV4}:${PORT}`,
  },
};

const NOT_A_MESSAGE = {
  isRequest: false,
  method: null,
  target: null,
  status: null,
  reason: null,
  version: null,
  headers: {},
  error: BAD_MESSAGE,
};

const headersOf = (lines) => {
  const headers = {};

  for (const line of lines) {
    const nameEnd = line.indexOf(NAME_END);

    if (line.length === 0) {
      break;
    }

    if (nameEnd > 0) {
      headers[line.slice(0, nameEnd).trim().toLowerCase()] = line.slice(nameEnd + 1).trim();
    }
  }

  return headers;
};

const read = (bytes) => {
  const [startLine, ...lines] = bytes.toString('utf8').split(LINE_END);
  const request = startLine.match(REQUEST_LINE);
  const response = startLine.match(STATUS_LINE);

  if (request !== null) {
    const [, method, target, version] = request;

    return { isRequest: true, method, target, status: null, reason: null, version, headers: headersOf(lines), error: null };
  }

  if (response !== null) {
    const [, version, status, reason = ''] = response;

    return { isRequest: false, method: null, target: null, status: Number(status), reason, version, headers: headersOf(lines), error: null };
  }

  return NOT_A_MESSAGE;
};

const lowercased = (headers) => {
  return Object.fromEntries(Object.entries(headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
};

const serialize = (data = {}) => {
  const version = data.version ?? VERSION;
  const isResponse = data.status !== undefined && data.status !== null;
  const method = data.method ?? METHOD_SEARCH;

  const startLine = isResponse
    ? `HTTP/${version} ${data.status} ${data.reason ?? REASON_OK}`
    : `${method} ${data.target ?? ANY_TARGET} HTTP/${version}`;

  const headers = isResponse
    ? lowercased(data.headers)
    : { ...HEADERS_OF_METHOD[method], ...lowercased(data.headers) };

  const lines = Object.entries(headers).map(([name, value]) => `${name.toUpperCase()}: ${value}`);

  return Buffer.from([startLine, ...lines, '', ''].join(LINE_END), 'utf8');
};

/**
 * A Simple Service Discovery Protocol message, the discovery of UPnP: HTTP over UDP on 239.255.255.250 port 1900.
 * M-SEARCH asks who is there, the devices answer with a response each, and announce themselves with NOTIFY.
 * @class
 * @implements {Layer}
 * @property {boolean} isRequest - Whether the message is M-SEARCH or NOTIFY and not an answer to a search.
 * @property {string} method - ssdp.METHOD_SEARCH or ssdp.METHOD_NOTIFY, null in a response.
 * @property {string} target - What the request is about, always '*'.
 * @property {number} status - Status code of a response, 200.
 * @property {string} reason - Reason phrase of a response.
 * @property {string} version - Version of HTTP, '1.1'.
 * @property {Object} headers - Header fields by lowercase name.
 * @property {string} error - SSDP_BAD_MESSAGE when the bytes are not a message.
 */
const SSDP = (() => {
  const { Layer, proto } = makeLayer('SSDP', `
    //@NE Simple Service Discovery Protocol, the discovery of UPnP. HTTP over UDP: M-SEARCH asks the devices of the link who they are, each answers with a response, and announces itself with NOTIFY. Sent to 239.255.255.250 and ff02::c. Recognised under UDP on port 1900: a search sent from another port is answered to that port and is not recognised.
    struct SSDPHeader {
      // SSDP has no fixed header: the message is text, a start line and header fields.
      uint8_t text[0];
    } __attribute__((packed));
  `, {
    osi: OsiModelLayers.Application,
    length: ($) => $._buf.length,
    toAlloc: (data) => serialize(data).length,
  });

  proto.parsed = function() {
    return read(this._buf);
  };

  proto.merge = function(data) {
    if (data == null || Buffer.isBuffer(data)) {
      return;
    }

    serialize(data).copy(this._buf);
  };

  proto.toObject = function() {
    return this.parsed();
  };

  for (const fieldName of READ_FIELDS) {
    attach.virtualField(proto, fieldName, {
      get() {
        return this.parsed()[fieldName];
      },
    });
  }

  return Layer;
})();

attach.docs(SSDP, {
  fields: {
    isRequest: 'Read only: true for M-SEARCH and NOTIFY, false for an answer to a search.',
    method: 'ssdp.METHOD_SEARCH by default. null in a response.',
    target: "What the request is about, '*' by default.",
    status: 'Status code. Giving it makes the message a response.',
    reason: "Reason phrase of a response, 'OK' by default.",
    version: "Version of HTTP, '1.1' by default.",
    headers: 'Header fields. Read by lowercase name, written in capitals. A search gets HOST, MAN, MX and ST when they are not given: ssdp:all, answered within a second.',
    error: 'Read only: SSDP_BAD_MESSAGE when the bytes are not a message.',
  },
  constants: [
    {
      title: 'Where the messages go',
      values: {
        PORT,
        ADDRESS_IPV4,
        ADDRESS_IPV6,
        HOP_LIMIT: 2,
      },
    },
    {
      title: 'Methods',
      field: 'method',
      values: {
        METHOD_SEARCH,
        METHOD_NOTIFY,
      },
    },
    {
      title: 'What to search for',
      field: 'headers.st',
      values: {
        SEARCH_ALL,
        ROOT_DEVICE: 'upnp:rootdevice',
      },
    },
    {
      title: 'Announcements',
      field: 'headers.nts',
      values: {
        ALIVE: 'ssdp:alive',
        BYEBYE: 'ssdp:byebye',
        UPDATE: 'ssdp:update',
      },
    },
    {
      title: 'Status codes',
      field: 'status',
      values: {
        STATUS_OK,
      },
    },
  ],
  example: "wire.packet().ipv4({ dst: ssdp.ADDRESS_IPV4, timeToLive: ssdp.HOP_LIMIT }).udp({ src: ssdp.PORT, dst: ssdp.PORT }).ssdp({ headers: { st: ssdp.SEARCH_ALL } })",
});

export { SSDP };
export default { SSDP };
