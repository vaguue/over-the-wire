An HTTPS request and an HTTPS server, each made of two sessions: a TLS session under an HTTP session.

Neither session touches the socket. The TLS session takes the bytes that came from the peer and gives back two things: records that have to travel to the peer, and the plaintext the peer sent. The HTTP session takes that plaintext and gives back whole messages. The script is the wiring between the socket and the two of them.

```
socket  --bytes-->  secure.receive()  --'data'-->  web.response()  -->  messages
socket  <--bytes--  'records'         <--          secure.send()   <--  wire.packet().http()
```

## The client

```javascript
import otw, { tls, http } from 'over-the-wire';

const url = new URL(process.argv[2] ?? 'https://example.com/');

const wire = otw();
const socket = await wire.socket().inet().stream().tcp().connect({ ip: url.hostname, port: Number(url.port || tls.PORT) });
const secure = tls.session({ serverName: url.hostname });
const web = http.session();

const show = (response) => {
  console.log(`${response.status} ${response.reason}, ${response.body.length} bytes`);
  console.log(response.body.toString());
};

secure.on('records', (records) => socket.write(records));
socket.on('data', (received) => secure.receive(received.buffer));

secure.on('data', (plaintext) => {
  web.response(plaintext).forEach(show);
});

secure.on('end', () => {
  web.end().forEach(show);
  wire.close();
});

const { version, cipher, peerCertificate } = await secure.handshake();

console.log(`${version}, ${cipher}, certificate of ${peerCertificate.subject}`);

const request = wire.packet().http({
  path: `${url.pathname}${url.search}`,
  headers: { Host: url.host, Connection: 'close' },
}).buffer;

web.request(request);
secure.send(request);
```

```
$ node https.js https://example.com/
TLSv1.3, TLS_AES_256_GCM_SHA384, certificate of CN=example.com
200 OK, 577 bytes
<!doctype html><html lang=en><head><meta charset=utf-8>...
```

## The server

A key and a certificate for it, once:

```
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout key.pem -out cert.pem -days 30 -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost"
```

```javascript
import fs from 'node:fs';
import otw, { tls, http } from 'over-the-wire';

const PORT = Number(process.argv[2] ?? 8443);
const key = fs.readFileSync('key.pem');
const cert = fs.readFileSync('cert.pem');

const wire = otw();
const listener = await wire.socket().inet().stream().tcp().bind({ port: PORT }).listen();

listener.on('data', (client) => {
  const secure = tls.session({ isServer: true, key, cert });
  const web = http.session();

  client.on('data', (received) => secure.receive(received.buffer));
  secure.on('records', (records) => client.write(records));

  secure.on('data', (plaintext) => {
    for (const request of web.request(plaintext)) {
      console.log(`${client.peer.ip} ${request.method} ${request.path}`);

      secure.send(wire.packet().http({
        status: http.STATUS_OK,
        headers: { 'Content-Type': 'text/plain' },
        body: `method=${request.method} path=${request.path} body="${request.body}"\n`,
      }).buffer);

      if (!request.keepAlive) {
        secure.end();
      }
    }
  });

  secure.on('end', () => client.end());

  secure.on('error', (err) => {
    console.log(`${client.peer.ip} ${err.code}`);
    client.destroy();
  });

  client.on('error', () => {});

  client.on('close', () => {
    secure.close();
    web.close();
  });
});

console.log(`https on ${PORT}: curl --cacert cert.pem https://localhost:${PORT}/`);
```

```
$ node https-server.js 8443
https on 8443: curl --cacert cert.pem https://localhost:8443/
127.0.0.1 GET /hello
127.0.0.1 POST /post
127.0.0.1 ERR_SSL_TLSV1_ALERT_UNKNOWN_CA
127.0.0.1 ERR_SSL_HTTP_REQUEST
```

The last two lines are a client that does not trust the certificate, and a client that spoke plain HTTP to the port.

## What each session does

- `tls.session({ serverName })` is the side that starts the handshake, `tls.session({ isServer: true, key, cert })` the side that answers it. OpenSSL of Node.js does the handshake and the encryption, as llhttp does the parsing for HTTP. `alpn` is a list of protocol names to offer; every other option (`ca`, `rejectUnauthorized`, `minVersion`, `maxVersion`, `SNICallback`, `requestCert`, ...) goes to `node:tls` as it is.
- `secure.receive(bytes)` takes what came from the peer, `secure.send(bytes)` takes what has to be protected. The session answers with events, because one call may produce several records or none: `'records'` is what has to be written to the peer, `'data'` is the plaintext the peer sent, `'secure'` is the end of the handshake, `'end'` is the peer's close_notify, `'error'` is what stopped the session, with the code also kept in `secure.error`.
- `await secure.handshake()` starts the handshake and resolves with what was agreed on: `version`, `cipher`, `alpn`, `serverName`, `authorized` and `peerCertificate`. It rejects when the certificate is not trusted. `secure.send()` before the handshake is over starts it as well, and the bytes travel as soon as the keys are there.
- `secure.end()` sends close_notify, `secure.close()` forgets the keys. Attach the listeners before the first `send`, `receive` or `handshake`: the first flight is emitted right away.
- `http.session()` is the same one as over plain TCP. It does not know there is TLS underneath: it is given plaintext and gives back messages.

## Reading the handshake of somebody else

A session without a role only reads. The handshake is readable until the keys are agreed on, which is enough to tell who connects where:

```javascript
const session = tls.session();
const capture = await wire.capture(wire.filter().tcp({ port: tls.PORT }));

for await (const packet of capture) {
  for (const record of session.read(packet)) {
    for (const message of record.handshake) {
      if (message.type === tls.HANDSHAKE_CLIENT_HELLO) {
        console.log(`${packet.layers.IPv4.src} -> ${message.serverName}, offers ${message.alpn.join(', ')}`);
      }
    }
  }
}
```

- `session.read(packet)` reads a segment as the next one of its connection and returns the records that end in it. A ClientHello with a post-quantum key share does not fit into one segment, so it takes the session to see it whole.
- Each record has `type`, `version`, `length`, `fragment`, the readable `handshake` messages and the `alert`. The hello messages are described: `serverName`, `alpn`, `versions`, `cipherSuites`, `random`, `sessionId`, `extensions`.
- Everything after the hello messages of TLS 1.3 is encrypted, and so is the application data of any version. Without the keys it stays a `fragment`.

The same exchange without TLS is in [An intercepting HTTP proxy](./http-proxy.md) and [HTTP over a TCP socket](./http.md).
