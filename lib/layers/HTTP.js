import http from 'node:http';
import { HTTPParser, methods } from 'node:_http_common';

import { OsiModelLayers } from '#lib/layers/osi';
import { makeLayer, attach } from '#lib/layers/define';
import { StreamState } from '#lib/streamState';

const LINE_END = '\r\n';
const RESPONSE_START = Buffer.from('HTTP/1.');
const SPACE = 0x20;
const LONGEST_METHOD = Math.max(...http.METHODS.map(method => method.length));
const METHODS = new Set(http.METHODS);
const DEFAULT_VERSION = '1.1';
const REPEATABLE_HEADER = 'set-cookie';
const EMPTY = Buffer.alloc(0);
const READ_FIELDS = ['isRequest', 'method', 'path', 'version', 'status', 'reason', 'headers', 'keepAlive', 'body', 'complete', 'messages', 'error'];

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
const READ_BODY = 0;
const SKIP_BODY = 1;
const METHOD_WITHOUT_RESPONSE_BODY = 'HEAD';
const FIRST_FINAL_STATUS = 200;
const READER_CLOSED = 'HPE_CLOSED_CONNECTION';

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

class ReadingProgress {
  constructor(isRequest, { skipsBody = () => false } = {}) {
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

    this.parser[HTTPParser.kOnHeadersComplete] = (versionMajor, versionMinor, rawHeaders, method, path, status, reason, upgrade, keepAlive) => {
      const headers = headersFrom([...this.flushedHeaders, ...(rawHeaders ?? [])]);
      const version = `${versionMajor}.${versionMinor}`;

      this.current = this.isRequest
        ? { isRequest: true, method: methods[method], path: this.flushedPath + (path ?? ''), version, headers, keepAlive }
        : { isRequest: false, version, status, reason, headers, keepAlive };

      this.flushedHeaders = [];
      this.flushedPath = '';
      this.bodyChunks = [];
      this.touched.push(this.current);

      return skipsBody(this.current) ? SKIP_BODY : READ_BODY;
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

    this.keep(this.error === null ? this.parser.execute(segment) : null);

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

  keep(result) {
    if (result instanceof Error) {
      this.error = result.code;
    }
  }

  end() {
    this.finished = [];

    if (this.error === null) {
      this.keep(this.parser.finish());
    }

    return this.finished;
  }
}

const parsersLeftOpen = new FinalizationRegistry((parser) => {
  parser.close();
});

/**
 * llhttp, the parser of Node.js, reading one direction of a connection. It keeps its place between
 * the calls of read, so a message may arrive in as many pieces as the segments it was sent in.
 * The parser lives outside the JavaScript heap: close gives it back, and a reader nobody holds any more is closed by itself.
 * @class
 * @property {boolean} isRequest - Whether this direction carries requests.
 * @property {ReadingProgress} progress - The parser and the message being read.
 * @property {string} error - The llhttp error code that stopped the reader, HPE_*.
 * @property {boolean} closed - Whether the parser was given back.
 */
class MessageReader {
  constructor(isRequest, options = {}) {
    this.isRequest = isRequest;
    this.progress = new ReadingProgress(isRequest, options);
    this.closed = false;

    parsersLeftOpen.register(this, this.progress.parser, this);
  }

  get error() {
    return this.progress.error;
  }

  read(segment) {
    return this.progress.read(segment);
  }

  end() {
    return this.progress.end();
  }

  close() {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.progress.error = this.progress.error ?? READER_CLOSED;
    parsersLeftOpen.unregister(this);
    this.progress.parser.close();
  }
}

const readerFor = (segment) => {
  return new MessageReader(!startsResponse(segment));
};

const readOnce = (segment) => {
  const reader = readerFor(segment);
  const head = reader.read(segment);

  reader.close();

  return head;
};

/**
 * One HTTP conversation and everything that has to be remembered while it lasts.
 * The session owns the state: the place llhttp stopped at in each direction, and the requests still waiting for their response.
 * Give it packets with read, or the bytes of a connection with request and response.
 * @class
 * @property {StreamState} state - The streams found in the packets given to read.
 * @property {string} error - The llhttp error code, HPE_*, that stopped request or response.
 */
class HttpSession {
  constructor() {
    const awaitingResponse = [];

    this.state = new StreamState();
    this.awaitingResponse = awaitingResponse;
    this.error = null;

    this.requests = new MessageReader(true);

    this.responses = new MessageReader(false, {
      skipsBody: ({ status }) => {
        if (status < FIRST_FINAL_STATUS) {
          return false;
        }

        return awaitingResponse.shift() === METHOD_WITHOUT_RESPONSE_BODY;
      },
    });
  }

  read(packet) {
    return packet.with(this.state).layers.HTTP?.messages ?? [];
  }

  request(bytes) {
    const { messages, error } = this.requests.read(bytes);

    this.error = error ?? this.error;
    this.awaitingResponse.push(...messages.map(({ method }) => method));

    return messages;
  }

  response(bytes) {
    const { messages, error } = this.responses.read(bytes);

    this.error = error ?? this.error;

    return messages;
  }

  end() {
    const messages = this.responses.end();

    this.close();

    return messages;
  }

  close() {
    this.requests.close();
    this.responses.close();
    this.state.clear();
  }
}

const session = () => {
  return new HttpSession();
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
 * Alone, a segment tells what fits in it. Read by a session (http.session().read(packet)), the segments of a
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
 * @property {boolean} keepAlive - Whether the connection lasts after this message, by its version and its Connection field.
 * @property {Buffer} body - The part of the body carried by this segment.
 * @property {boolean} complete - Whether the header fields of the message are known by the end of this segment.
 * @property {Object[]} messages - The messages that end in this segment, each with its whole body.
 * @property {string} error - The llhttp error code, HPE_*, when the bytes are not HTTP.
 */
const HTTP = (() => {
  const { Layer, proto } = makeLayer('HTTP', `
    //@NE Hypertext Transfer Protocol, HTTP/1.x, RFC 9112. Read by llhttp, the parser of Node.js. Recognised under TCP on any port by the way the segment starts. A segment alone tells what fits in it. A message in several segments is read by a session, which owns the state: http.session().read(packet). HTTPS is read by giving the plaintext of a tls.session to request and response of an http.session. HTTP/2 is not read.
    struct HTTPHeader {
      // HTTP has no fixed header: the message is text, read by llhttp.
      uint8_t text[0];
    } __attribute__((packed));
  `, {
    osi: OsiModelLayers.Application,
    length: (self) => self._buf.length,
    toAlloc: (data) => serialize(data).length,
  });

  Layer.spansSegments = true;
  Layer.namespace = { session };

  Layer.recognises = (payload) => {
    if (payload.length < RESPONSE_START.length) {
      return false;
    }

    return startsResponse(payload) || startsWithMethod(payload);
  };

  proto.segment = function segment() {
    return this._buf.subarray(0, this.length);
  };

  proto.parsed = function parsed() {
    if (this.head === undefined) {
      this.head = readOnce(this.segment());
    }

    return this.head;
  };

  proto.continueStream = function continueStream(flow, state) {
    if (flow.context === null) {
      flow.context = readerFor(this.segment());
    }

    this.head = flow.context.read(this.segment());

    if (this.head.error !== null) {
      state.forget(flow.key);
    }
  };

  proto.merge = function merge(data) {
    serialize(data).copy(this._buf);
    this.head = undefined;
  };

  proto.toObject = function toObject() {
    const { isRequest, ...fields } = this.parsed();
    return { isRequest, isResponse: !isRequest, ...fields };
  };

  attach.virtualField(proto, 'isResponse', {
    get() {
      return !this.parsed().isRequest;
    },
  });

  for (const field of READ_FIELDS) {
    attach.virtualField(proto, field, {
      get() {
        return this.parsed()[field];
      },
    });
  }

  return Layer;
})();

attach.docs(HTTP, {
  fields: {
    method: 'Request: the method, one of http.METHOD_*. GET by default.',
    path: 'Request: the request target. / by default.',
    status: 'Response: the status code. Describing a status makes the message a response.',
    reason: 'Response: the reason phrase. Filled from the status code.',
    version: 'Protocol version. 1.1 by default.',
    headers: 'Header fields. Read by lowercase name, written as given.',
    body: 'Buffer with the part of the body in this segment. Content-Length is filled automatically.',
    keepAlive: 'Read only: the connection lasts after this message, by its version and its Connection field.',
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
});

export { HTTP, HttpSession, MessageReader };
export default { HTTP };
