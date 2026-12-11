HTTP over UDP: a request in a datagram, to a `node:http` server that never listens on TCP.

HTTP does not care what carries its bytes. The server here gets each datagram as a connection. On the client `wire.http()` is Node's own HTTP machinery without a socket: it gives the request as bytes and takes the bytes of the response back.

```javascript
import nodeHttp from 'node:http';
import { Duplex } from 'node:stream';
import otw from 'over-the-wire';

const LOOPBACK = '127.0.0.1';
const PORT = 8080;

const wire = otw();

const serverSocket = await wire.socket().inet().dgram().udp().bind({ ip: LOOPBACK, port: PORT });
const server = nodeHttp.createServer((request, response) => {
  response.end(`you asked for ${request.url} over UDP\n`);
});

serverSocket.on('data', (datagram) => {
  const connection = new Duplex({
    read() {},
    write(bytes, encoding, sent) {
      if (bytes.length === 0) {
        sent();
        return;
      }

      serverSocket.write({ data: bytes, to: datagram.peer }, sent);
    },
  });

  server.emit('connection', connection);
  connection.push(datagram.buffer);
});

const clientSocket = await wire.socket().inet().dgram().udp().to({ ip: LOOPBACK, port: PORT });
const exchange = wire.http(`http://${LOOPBACK}:${PORT}/hello`, { headers: { host: 'udp.example' } });

clientSocket.on('data', (datagram) => {
  exchange.deliver(datagram.buffer);
});

clientSocket.write(await exchange.requestBytes());

const response = await exchange.response;

console.log(`${response.status} ${response.reason} (HTTP/${response.httpVersion})`);
console.log(response.body.toString());

wire.close();
```

```
$ node http-over-udp.js
200 OK (HTTP/1.1)
you asked for /hello over UDP
```

- `wire.socket().inet().dgram().udp()` is a datagram socket of the library; `bind` makes it the server's, `to` the client's.
- `wire.http(url, options)` opens no socket. `requestBytes()` is the request to put on the wire, `deliver(bytes)` takes what came back, and `response` resolves once the whole message has been read.
- One message has to fit one datagram here: nothing reorders or repeats them.
