An HTTP request over a TCP socket of the library, where every segment is written by this code.

`wire.socket().inet().raw().tcp()` is a socket that carries TCP segments: the system adds the IP header, everything from the TCP header on is ours. So the script does the handshake, the sequence numbers and the acknowledgements itself, builds the request with the `HTTP` layer and puts it into a segment it crafted. The answer is read by an HTTP session, because it may take several segments and somebody has to remember where the previous one stopped.

The operating system does not know about this connection, so when the peer's SYN+ACK reaches its kernel it answers with a RST and tears the connection down before the exchange finishes. The connection is kept alive by dropping those resets, once:

```
# Linux, for the duration of the run
iptables -A OUTPUT -p tcp --dport 8080 --tcp-flags RST RST -j DROP
```

```javascript
import otw, { tcp, http } from 'over-the-wire';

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
const session = http.session();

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

  return packet;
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
  const messages = session.read(incoming);
  const { TCP } = incoming.layers;
  const carried = TCP.next?.length ?? 0;

  for (const message of messages) {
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
- `http.session()` owns the state of the conversation. `session.read(packet)` reads a segment as the next one of its connection and returns the messages that end in it, whole, parsed by llhttp, the parser of Node.js. Give it the packets in the order they arrived.
- This is one connection with one segment in flight and no retransmission: enough for a request and its answer on a local network, not a TCP stack.
- A raw TCP socket receives segments on Linux. macOS does not deliver TCP to raw sockets.

To watch somebody else's requests instead, give a session the packets of a capture:

```javascript
const session = http.session();
const capture = await wire.capture(wire.filter().tcp({ port: tcp.PORT_HTTP }));

for await (const packet of capture) {
  for (const message of session.read(packet)) {
    console.log(message.isRequest ? `${message.method} ${message.path}` : `${message.status} ${message.body.length} bytes`);
  }
}
```

The same exchange over a datagram socket is in [HTTP over UDP](./http-over-udp.md), and a proxy that reads and rewrites what passes through it in [An intercepting HTTP proxy](./http-proxy.md).
