An HTTP request over a socket of the library: first over a TCP socket where every segment is written by this code, then, for fun, over a UDP socket.

## Over a TCP socket

`wire.socket().inet().raw().tcp()` is a socket that carries TCP segments: the system adds the IP header, everything from the TCP header on is ours. So the script does the handshake, the sequence numbers and the acknowledgements itself, builds the request with the `HTTP` layer and puts it into a segment it crafted. The answer is read with a state, because it may take several segments.

The operating system does not know about this connection, so when the peer's SYN+ACK reaches its kernel it answers with a RST and tears the connection down before the exchange finishes. The connection is kept alive by dropping those resets, once:

```
# Linux, for the duration of the run
iptables -A OUTPUT -p tcp --dport 8080 --tcp-flags RST RST -j DROP
```

```javascript
import otw, { tcp } from 'over-the-wire';

const url = new URL(process.argv[2] ?? 'http://127.0.0.1:8080/');
const host = url.hostname;
const port = Number(url.port || tcp.PORT_HTTP);
const SEQUENCE_SPACE = 2 ** 32;
const WINDOW = 65535;
const TIMEOUT_MS = 4000;

const wire = otw();
const { iface } = await wire.route(host);
const { ipv4: source } = wire.addresses(iface);
const socket = await wire.socket().inet().raw().tcp().to({ ip: host });
const sourcePort = 40000 + Math.floor(Math.random() * 20000);
const theirSegments = wire.filter().ipv4({ src: host }).tcp({ src: port, dst: sourcePort });
const state = otw.state();

const connection = {
  sequence: Math.floor(Math.random() * SEQUENCE_SPACE),
  acknowledged: 0,
};

const segment = (flags) => {
  return wire.packet()
    .ipv4({ src: source, dst: host })
    .tcp({ src: sourcePort, dst: port, seq: connection.sequence, ack: connection.acknowledged, windowSize: WINDOW, flags });
};

const send = (description, sequenceTaken = 0) => {
  socket.write(description.build().layers.TCP.buffer);
  connection.sequence = (connection.sequence + sequenceTaken) % SEQUENCE_SPACE;
};

const nextFromServer = async () => {
  const packet = await socket.expect(theirSegments, { timeout: TIMEOUT_MS });

  if (packet === null) {
    throw new Error(`No answer from ${host}:${port}`);
  }

  return packet.with(state);
};

send(segment({ syn: 1 }), 1);

const synAck = (await nextFromServer()).layers.TCP;

if (!(synAck.flags.syn && synAck.flags.ack)) {
  throw new Error('The server did not accept the connection');
}

connection.acknowledged = (synAck.seq + 1) % SEQUENCE_SPACE;
send(segment({ ack: 1 }));

const request = segment({ psh: 1, ack: 1 }).http({
  method: process.env.HTTP_METHOD ?? 'GET',
  path: `${url.pathname}${url.search}`,
  headers: { Host: url.host, Connection: 'close' },
  body: process.env.HTTP_BODY,
});

send(request, request.build().layers.HTTP.length);

for (;;) {
  const incoming = await nextFromServer();
  const { TCP, HTTP } = incoming.layers;
  const carried = TCP.next?.length ?? 0;

  for (const message of HTTP?.messages ?? []) {
    console.log(`${message.status} ${message.reason} (HTTP/${message.version})`);

    for (const [name, value] of Object.entries(message.headers)) {
      console.log(`${name}: ${value}`);
    }

    console.log('');
    console.log(message.body.toString());
  }

  if (TCP.flags.fin) {
    connection.acknowledged = (TCP.seq + carried + 1) % SEQUENCE_SPACE;
    send(segment({ fin: 1, ack: 1 }), 1);
    break;
  }

  if (carried > 0) {
    connection.acknowledged = (TCP.seq + carried) % SEQUENCE_SPACE;
    send(segment({ ack: 1 }));
  }
}

wire.close();
```

```
$ sudo iptables -A OUTPUT -p tcp --dport 8080 --tcp-flags RST RST -j DROP
$ sudo node http.js http://10.0.0.2:8080/hello
200 OK (HTTP/1.1)
content-type: text/plain
connection: close
content-length: 31

method=GET path=/hello body=""
```

- `segment(flags)` describes one segment. The IPv4 layer is there only so that the TCP checksum is counted over the right addresses; what goes into the socket is the TCP layer and what follows it.
- `.http({ method, path, headers, body })` is the request, built by the `HTTP` layer.
- `packet.with(state)` reads a segment as the next one of its connection. `HTTP.messages` are the messages that end in it, whole, parsed by llhttp, the parser of Node.js. The state is yours: one per connection or capture, given to every packet in the order it arrived.
- This is one connection with one segment in flight and no retransmission: enough for a request and its answer on a local network, not a TCP stack.
- A raw TCP socket receives segments on Linux. macOS does not deliver TCP to raw sockets.

## Over a UDP socket

HTTP does not care what carries its bytes. Here the request travels in a datagram, to a `node:http` server that never listens on TCP: each datagram is handed to it as a connection. On the client `wire.http()` is Node's own HTTP machinery without a socket: it gives the request as bytes and takes the bytes of the response back.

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

- `wire.http(url, options)` opens no socket. `requestBytes()` is the request to put on the wire, `deliver(bytes)` takes what came back, and `response` resolves once the whole message has been read.
- One message has to fit one datagram here: nothing reorders or repeats them.

## Reading someone else's traffic

- To watch ordinary requests instead of crafting one, read a capture with a state. A message rarely fits one segment, so the `HTTP` layer continues from the previous segment of the same connection and hands out each message when its last byte arrives, parsed by llhttp, the parser of Node.js:

  ```javascript
  const state = otw.state();
  const capture = await wire.capture(wire.filter().tcp({ port: tcp.PORT_HTTP }));

  for await (const packet of capture) {
    for (const message of packet.with(state).layers.HTTP?.messages ?? []) {
      console.log(message.isRequest ? `${message.method} ${message.path}` : `${message.status} ${message.body.length} bytes`);
    }
  }
  ```

  The state is yours: one per capture, given to every packet in the order it was captured. Without it `packet.layers.HTTP` tells only what fits the one segment. See the layer in `otw docs http`.
