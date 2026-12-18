HTTP over UDP: a request in one datagram, the response in another, and no TCP anywhere.

HTTP does not care what carries its bytes. Both sides here are datagram sockets of the library. A message is written by the `HTTP` layer and read by an `http.session()`, the same two things that read and write HTTP over TCP.

```javascript
import otw, { http } from 'over-the-wire';

const LOOPBACK = '127.0.0.1';
const PORT = 8080;

const wire = otw();

const bytesOf = (message) => {
  return wire.packet().http(message).buffer;
};

const server = await wire.socket().inet().dgram().udp().bind({ ip: LOOPBACK, port: PORT });

server.on('data', (datagram) => {
  const session = http.session();

  for (const request of session.request(datagram.buffer)) {
    const response = bytesOf({
      status: http.STATUS_OK,
      headers: { 'content-type': 'text/plain' },
      body: `you asked for ${request.path} over UDP\n`,
    });

    server.write({ data: response, to: datagram.peer });
  }
});

const client = await wire.socket().inet().dgram().udp().to({ ip: LOOPBACK, port: PORT });
const session = http.session();
const request = bytesOf({ method: http.METHOD_GET, path: '/hello', headers: { host: 'udp.example' } });

client.on('data', (datagram) => {
  for (const response of session.response(datagram.buffer)) {
    console.log(`${response.status} ${response.reason} (HTTP/${response.version})`);
    console.log(response.body.toString());
    wire.close();
  }
});

session.request(request);
client.write(request);
```

```
$ node http-over-udp.js
200 OK (HTTP/1.1)
you asked for /hello over UDP
```

- `wire.socket().inet().dgram().udp()` is a datagram socket of the library; `bind` makes it the server's, `to` the client's.
- `wire.packet().http(message).buffer` is a request or a response as bytes.
- `http.session()` owns the state of one conversation: `session.request(bytes)` and `session.response(bytes)` return the messages that became whole. The server starts a session per datagram, the client keeps one for its exchange.
- One message has to fit one datagram here: nothing reorders or repeats them.
