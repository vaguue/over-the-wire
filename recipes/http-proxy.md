An intercepting HTTP proxy, in the manner of Burp: every request and response that passes is read whole, shown, and may be rewritten on the way.

Point a client at it (`curl -x http://127.0.0.1:8080 ...`, or the proxy setting of a browser). `intercept.request` and `intercept.response` get each message as an object and return what should travel on.

```javascript
import otw, { http } from 'over-the-wire';

const PORT = Number(process.argv[2] ?? 8080);
const WITHOUT_BODY = [http.STATUS_NO_CONTENT, http.STATUS_NOT_MODIFIED];
const HOP_BY_HOP = ['connection', 'proxy-connection', 'keep-alive', 'transfer-encoding', 'content-length'];

const wire = otw();
let exchanges = 0;

const intercept = {
  request(request) {
    request.headers['x-intercepted-by'] = 'over-the-wire';
    return request;
  },
  response(response) {
    return response;
  },
};

const bytesOf = (message) => {
  return wire.packet().http(message).buffer;
};

const endToEnd = (headers) => {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !HOP_BY_HOP.includes(name)));
};

const originOf = (request) => {
  const url = new URL(request.path, `http://${request.headers.host}`);

  return { host: url.hostname, port: Number(url.port || http.PORT), path: `${url.pathname}${url.search}`, url };
};

const connectTo = (host, port) => {
  return wire.socket().inet().stream().tcp().connect({ ip: host, port });
};

const openUpstream = async (upstreams, host, port) => {
  const key = `${host}:${port}`;
  const socket = await connectTo(host, port);
  const upstream = { socket, session: http.session(), waiting: null };

  const settle = (responses, failure) => {
    const [response = null] = responses.filter(({ status }) => status >= http.STATUS_OK);
    const { waiting } = upstream;

    if (waiting === null || (response === null && failure === null)) {
      return;
    }

    upstream.waiting = null;

    if (response === null) {
      waiting.reject(failure);
    }
    else {
      waiting.resolve(response);
    }
  };

  socket.on('data', (received) => {
    settle(upstream.session.response(received.buffer), null);
  });

  socket.on('end', () => {
    settle(upstream.session.end(), new Error(`${key} closed the connection without a response`));
  });

  socket.on('error', (err) => {
    settle([], err);
  });

  socket.on('close', () => {
    upstream.session.close();

    if (upstreams.get(key) === upstream) {
      upstreams.delete(key);
    }
  });

  upstreams.set(key, upstream);

  return upstream;
};

const forward = async (upstreams, request) => {
  const { host, port, path, url } = originOf(request);
  const upstream = upstreams.get(`${host}:${port}`) ?? await openUpstream(upstreams, host, port);
  const headers = { ...endToEnd(request.headers), host: url.host };

  if (request.body.length > 0) {
    headers['content-length'] = String(request.body.length);
  }

  const requestBytes = bytesOf({ ...request, path, headers });

  const response = await new Promise((resolve, reject) => {
    upstream.waiting = { resolve, reject };
    upstream.session.request(requestBytes);
    upstream.socket.write(requestBytes);
  });

  if (!response.keepAlive) {
    upstreams.delete(`${host}:${port}`);
    upstream.socket.end();
  }

  return response;
};

const toClient = (request, response) => {
  const headers = endToEnd(response.headers);
  const carriesLength = request.method !== http.METHOD_HEAD && !WITHOUT_BODY.includes(response.status);

  if (carriesLength) {
    headers['content-length'] = String(response.body.length);
  }
  else if (response.headers['content-length'] !== undefined) {
    headers['content-length'] = response.headers['content-length'];
  }

  if (!request.keepAlive) {
    headers.connection = 'close';
  }

  return bytesOf({ ...response, headers });
};

const tunnel = async (client, request) => {
  const [host, port] = request.path.split(':');

  try {
    const upstream = await connectTo(host, Number(port));

    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.write(bytesOf({ status: http.STATUS_OK, reason: 'Connection Established' }));
    client.pipe(upstream);
    upstream.pipe(client);
  }
  catch (err) {
    client.destroy();
  }

  console.log(`#${++exchanges} CONNECT ${request.path} -> tunnel, the bytes inside are not read`);
};

const exchange = async (client, upstreams, request) => {
  const number = ++exchanges;
  const sent = intercept.request(request);

  try {
    const response = intercept.response(await forward(upstreams, sent), sent);

    if (!sent.keepAlive) {
      client.end(toClient(sent, response));
    }
    else {
      client.write(toClient(sent, response));
    }

    console.log(`#${number} ${sent.method} ${originOf(sent).url.href} -> ${response.status} ${response.reason}, ${response.body.length} bytes`);
  }
  catch (err) {
    client.write(bytesOf({ status: http.STATUS_BAD_GATEWAY, headers: { 'content-length': '0' } }));
    console.log(`#${number} ${sent.method} ${sent.path} -> ${err.message}`);
  }
};

const proxy = await wire.socket().inet().stream().tcp().bind({ port: PORT }).listen();

proxy.on('data', (client) => {
  const session = http.session();
  const upstreams = new Map();
  let inOrder = Promise.resolve();

  const onBytes = (received) => {
    for (const request of session.request(received.buffer)) {
      if (request.method === http.METHOD_CONNECT) {
        client.off('data', onBytes);
        tunnel(client, request);
        return;
      }

      inOrder = inOrder.then(() => exchange(client, upstreams, request));

      if (!request.keepAlive) {
        client.off('data', onBytes);
        return;
      }
    }

    if (session.error !== null) {
      client.end(bytesOf({ status: http.STATUS_BAD_REQUEST, headers: { 'content-length': '0' } }));
    }
  };

  client.on('data', onBytes);
  client.on('error', () => {});

  client.on('close', () => {
    session.close();

    for (const { socket } of upstreams.values()) {
      socket.destroy();
    }
  });
});

console.log(`proxy on ${PORT}: curl -x http://127.0.0.1:${PORT} http://example.com/`);
```

```
$ node http-proxy.js 8080
proxy on 8080: curl -x http://127.0.0.1:8080 http://example.com/
#1 GET http://10.0.0.2:9000/a?x=1 -> 200 OK, 48 bytes
#2 POST http://10.0.0.2:9000/post -> 200 OK, 51 bytes
#3 HEAD http://10.0.0.2:9000/head -> 200 OK, 0 bytes
#4 CONNECT example.com:443 -> tunnel, the bytes inside are not read
```

- `http.session()` owns the state of one conversation. `session.request(bytes)` and `session.response(bytes)` take the bytes of a connection as they arrive, in pieces of any size, and return the messages that became whole: headers, and the body with chunked encoding removed. `session.end()` closes a response that lasts until the connection does, and `session.close()` gives the parsers back when the conversation is over.
- The session knows which request a response answers, so a response to `HEAD` is not waited on for a body.
- `wire.packet().http(message).buffer` writes a message back as bytes, after `intercept` had its way with it.
- The listening side and the connection to the origin are sockets of the library: `wire.socket().inet().stream().tcp()` with `.listen()` or `.connect()`. The system keeps the connections; the library hands out what arrives as packets with the bytes in `buffer`, and `wire.close()` closes all of them. A host name in `connect` is resolved by the system.
- HTTPS passes through a `CONNECT` tunnel unread. Reading it takes a TLS session on each side of the proxy, as in [HTTPS: a TLS session under an HTTP session](./https.md), and a certificate authority of the proxy's own that the client trusts, which this recipe does not have.
- `request.keepAlive` is false for a request with `Connection: close` and for an HTTP/1.0 one: it gets its response and then the end of the connection. Whatever the client sends after such a request is not read.
- A client connection keeps one connection to each origin it talks to and sends its requests over it one after another, each with its own session. A message is held in memory whole before it travels on.
