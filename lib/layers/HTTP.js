import http from 'node:http';
import { HTTPParser, methods } from 'node:_http_common';

import { OsiModelLayers } from '#lib/layers/osi';

const LINE_END = '\r\n';
const RESPONSE_START = Buffer.from('HTTP/1.');
const SPACE = 0x20;
const LONGEST_METHOD = Math.max(...http.METHODS.map(method => method.length));
const METHODS = new Set(http.METHODS);
const DEFAULT_VERSION = '1.1';
const REPEATABLE_HEADER = 'set-cookie';
const EMPTY = Buffer.alloc(0);

const isUppercaseLetter = (byte) => {
  return byte >= 0x41 && byte <= 0x5a;
};

const startsWithMethod = (payload) => {
  if (!isUppercaseLetter(payload[0])) {
    return false;
  }

  const searchEnd = Math.min(payload.length, LONGEST_METHOD + 1);

  for (let position = 1; position < searchEnd; position++) {
    if (payload[position] === SPACE) {
      return METHODS.has(payload.latin1Slice(0, position));
    }
  }

  return false;
};

const startsResponse = (payload) => {
  return payload.compare(RESPONSE_START, 0, RESPONSE_START.length, 0, RESPONSE_START.length) === 0;
};

const NAME_AND_VALUE = 2;

const headersFrom = (rawHeaders) => {
  const headers = {};

  for (let position = 0; position < rawHeaders.length; position += NAME_AND_VALUE) {
    const name = rawHeaders[position].toLowerCase();
    const value = rawHeaders[position + 1];

    if (name === REPEATABLE_HEADER) {
      headers[name] = [...(headers[name] ?? []), value];
    }
    else if (headers[name] === undefined) {
      headers[name] = value;
    }
    else {
      headers[name] = `${headers[name]}, ${value}`;
    }
  }

  return headers;
};

/**
 * llhttp, the parser of Node.js, reading one direction of a connection. It keeps its place between
 * the calls of read, so a message may arrive in as many pieces as the segments it was sent in.
 * @class
 * @property {boolean} isRequest - Whether this direction carries requests.
 * @property {Object} current - The message being read, once its header fields are complete.
 * @property {string} error - The llhttp error code that stopped the reader, HPE_*.
 */
class MessageReader {
  constructor(isRequest) {
    this.isRequest = isRequest;
    this.parser = new HTTPParser();
    this.current = null;
    this.error = null;
    this.flushedHeaders = [];
    this.flushedPath = '';
    this.bodyChunks = [];
    this.touched = [];
    this.touchedBody = [];
    this.finished = [];

    this.parser.initialize(isRequest ? HTTPParser.REQUEST : HTTPParser.RESPONSE, {});

    this.parser[HTTPParser.kOnHeaders] = (rawHeaders, path) => {
      this.flushedHeaders.push(...rawHeaders);
      this.flushedPath += path;
    };

    this.parser[HTTPParser.kOnHeadersComplete] = (versionMajor, versionMinor, rawHeaders, method, path, status, reason) => {
      const headers = headersFrom([...this.flushedHeaders, ...(rawHeaders ?? [])]);
      const version = `${versionMajor}.${versionMinor}`;

      this.current = this.isRequest
        ? { isRequest: true, method: methods[method], path: this.flushedPath + (path ?? ''), version, headers }
        : { isRequest: false, version, status, reason, headers };

      this.flushedHeaders = [];
      this.flushedPath = '';
      this.bodyChunks = [];
      this.touched.push(this.current);
    };

    this.parser[HTTPParser.kOnBody] = (buffer, start, length) => {
      const chunk = start === undefined ? buffer : buffer.subarray(start, start + length);

      this.bodyChunks.push(chunk);

      if (this.current === this.touched[0]) {
        this.touchedBody.push(chunk);
      }
    };

    this.parser[HTTPParser.kOnMessageComplete] = () => {
      this.finished.push({ ...this.current, body: Buffer.concat(this.bodyChunks) });
      this.current = null;
      this.flushedHeaders = [];
      this.flushedPath = '';
      this.bodyChunks = [];
    };
  }

  read(segment) {
    this.touched = this.current === null ? [] : [this.current];
    this.touchedBody = [];
    this.finished = [];

    const result = this.error === null ? this.parser.execute(segment) : null;

    if (result instanceof Error) {
      this.error = result.code;
    }

    const [first = null] = this.touched;

    return {
      isRequest: this.isRequest,
      ...first,
      body: Buffer.concat(this.touchedBody),
      complete: first !== null,
      messages: this.finished,
      error: this.error,
    };
  }
}

const readerFor = (segment) => {
  return new MessageReader(!startsResponse(segment));
};

const readInStream = (flow, segment) => {
  if (flow.context === null) {
    flow.context = readerFor(segment);
  }

  return flow.context.read(segment);
};

const bodyBytes = (body) => {
  if (body === undefined || body === null) {
    return EMPTY;
  }

  return Buffer.isBuffer(body) ? body : Buffer.from(body);
};

const serialize = (data = {}) => {
  const version = data.version ?? DEFAULT_VERSION;
  const body = bodyBytes(data.body);
  const isResponse = data.status !== undefined;

  const startLine = isResponse
    ? `HTTP/${version} ${data.status} ${data.reason ?? http.STATUS_CODES[data.status] ?? ''}`.trimEnd()
    : `${data.method ?? 'GET'} ${data.path ?? '/'} HTTP/${version}`;

  const lines = [startLine];
  let lengthIsGiven = false;

  for (const [name, value] of Object.entries(data.headers ?? {})) {
    const lowerName = name.toLowerCase();

    if (lowerName === 'content-length' || lowerName === 'transfer-encoding') {
      lengthIsGiven = true;
    }

    for (const single of Array.isArray(value) ? value : [value]) {
      lines.push(`${name}: ${single}`);
    }
  }

  if (body.length > 0 && !lengthIsGiven) {
    lines.push(`Content-Length: ${body.length}`);
  }

  return Buffer.concat([Buffer.from(`${lines.join(LINE_END)}${LINE_END}${LINE_END}`, 'latin1'), body]);
};

/**
 * HTTP/1.x in one TCP segment, read by llhttp, the parser of Node.js.
 * Alone, a segment tells what fits in it. Read with a state (packet.with(state)), the segments of a
 * connection continue each other, and messages come out whole.
 * @class
 * @implements {Layer}
 * @property {boolean} isRequest - Whether the segment belongs to a request.
 * @property {boolean} isResponse - Whether the segment belongs to a response.
 * @property {string} method - Request method.
 * @property {string} path - Request target.
 * @property {string} version - Protocol version, '1.1'.
 * @property {number} status - Response status code.
 * @property {string} reason - Response reason phrase.
 * @property {Object} headers - Header fields by lowercase name.
 * @property {Buffer} body - The part of the body carried by this segment.
 * @property {boolean} complete - Whether the header fields of the message are known by the end of this segment.
 * @property {Object[]} messages - The messages that end in this segment, each with its whole body.
 * @property {string} error - The llhttp error code, HPE_*, when the bytes are not HTTP.
 */
class HTTP {
  name = 'HTTP';

  constructor(data = {}, { prev = null, allocated = null, state = null, flow = null } = {}) {
    this.prev = prev;
    this.next = null;
    this.head = null;
    this.buffer = Buffer.isBuffer(data) ? data : serialize(data);
    this.length = allocated ?? this.buffer.length;

    if (flow !== null) {
      this.head = readInStream(flow, this.buffer.subarray(0, this.length));

      if (this.head.error !== null) {
        state.forget(flow.key);
      }
    }
  }

  static spansSegments = true;

  static osi = OsiModelLayers.Application;
  osi = OsiModelLayers.Application;

  static toAlloc = (data) => serialize(data).length;

  static recognises(payload) {
    if (payload.length < RESPONSE_START.length) {
      return false;
    }

    return startsResponse(payload) || startsWithMethod(payload);
  }

  static docs = {
    title: 'Hypertext Transfer Protocol',
    summary: 'HTTP/1.x, RFC 9112, read by llhttp, the parser of Node.js. Recognised under TCP on any port by the way the segment starts. A segment alone tells what fits in it. A message in several segments is read with a state: packet.with(otw.state()).layers.HTTP.messages. TLS and HTTP/2 are not read.',
    fields: {
      method: 'Request: the method, one of http.METHOD_*. GET by default.',
      path: 'Request: the request target. / by default.',
      status: 'Response: the status code. Describing a status makes the message a response.',
      reason: 'Response: the reason phrase. Filled from the status code.',
      version: 'Protocol version. 1.1 by default.',
      headers: 'Header fields. Read by lowercase name, written as given.',
      body: 'Buffer with the part of the body in this segment. Content-Length is filled automatically.',
      isRequest: 'Read only: the segment starts a request.',
      isResponse: 'Read only: the segment starts a response.',
      complete: 'Read only: the header fields of the message are known by the end of this segment.',
      messages: 'Read only: the messages that end in this segment, each with its headers and its whole body, chunked encoding removed.',
      error: 'Read only: the llhttp error code, HPE_*, when the bytes stop being HTTP.',
    },
    constants: [
      {
        title: 'Ports',
        values: {
          PORT: 80,
          PORT_ALTERNATIVE: 8080,
        },
      },
      {
        title: 'Methods',
        field: 'method',
        values: Object.fromEntries(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE'].map(method => [`METHOD_${method}`, method])),
      },
      {
        title: 'Status codes',
        field: 'status',
        values: {
          STATUS_OK: 200,
          STATUS_NO_CONTENT: 204,
          STATUS_MOVED_PERMANENTLY: 301,
          STATUS_FOUND: 302,
          STATUS_NOT_MODIFIED: 304,
          STATUS_BAD_REQUEST: 400,
          STATUS_UNAUTHORIZED: 401,
          STATUS_FORBIDDEN: 403,
          STATUS_NOT_FOUND: 404,
          STATUS_TOO_MANY_REQUESTS: 429,
          STATUS_INTERNAL_SERVER_ERROR: 500,
          STATUS_BAD_GATEWAY: 502,
          STATUS_SERVICE_UNAVAILABLE: 503,
        },
      },
    ],
    example: "wire.filter().tcp({ port: http.PORT }).http({ method: http.METHOD_GET })",
  };

  parsed() {
    if (this.head === null) {
      const segment = this.buffer.subarray(0, this.length);
      this.head = readerFor(segment).read(segment);
    }

    return this.head;
  }

  get isRequest() {
    return this.parsed().isRequest;
  }

  get isResponse() {
    return !this.parsed().isRequest;
  }

  get method() {
    return this.parsed().method;
  }

  get path() {
    return this.parsed().path;
  }

  get version() {
    return this.parsed().version;
  }

  get status() {
    return this.parsed().status;
  }

  get reason() {
    return this.parsed().reason;
  }

  get headers() {
    return this.parsed().headers;
  }

  get body() {
    return this.parsed().body;
  }

  get complete() {
    return this.parsed().complete;
  }

  get messages() {
    return this.parsed().messages;
  }

  get error() {
    return this.parsed().error;
  }

  toObject() {
    const { isRequest, ...fields } = this.parsed();
    return { isRequest, isResponse: !isRequest, ...fields };
  }

  merge(data) {
    serialize(data).copy(this.buffer);
    this.head = null;
  }

  defaults() {}

  nextProto() {
    return null;
  }
}

export { HTTP };
export default { HTTP };
