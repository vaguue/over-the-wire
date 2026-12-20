`tun2socks`: a network interface whose traffic leaves through a SOCKS5 proxy. Programs that know nothing about proxies connect as usual, the system routes their packets to the interface, and this program opens every connection again through the proxy.

```javascript
import net from 'node:net';
import { once } from 'node:events';
import { pipeline } from 'node:stream';
import otw from 'over-the-wire';

const [proxyHost, proxyPort] = process.argv[2].split(':');

const wire = otw();
const tun = wire.tun({ address: '198.18.0.1/15' });
const stack = tun.tcpip();

const take = async (socket, size) => {
  while (true) {
    const bytes = socket.read(size);

    if (bytes !== null) {
      return bytes;
    }

    await once(socket, 'readable');
  }
};

stack.on('connection', async (connection) => {
  const { ip, port } = connection.dst;
  const proxy = net.connect({ host: proxyHost, port: Number(proxyPort) });

  try {
    await once(proxy, 'connect');

    proxy.write(Buffer.from([5, 1, 0]));
    await take(proxy, 2);

    proxy.write(Buffer.from([5, 1, 0, 1, ...ip.split('.').map(Number), port >> 8, port & 0xff]));

    const [, status] = await take(proxy, 10);

    if (status !== 0) {
      throw new Error(`the proxy answered ${status}`);
    }
  }
  catch (err) {
    proxy.destroy();
    connection.refuse();
    console.log(`${ip}:${port} refused: ${err.message}`);
    return;
  }

  console.log(`${ip}:${port}`);

  const stream = connection.accept();

  pipeline(stream, proxy, () => {});
  pipeline(proxy, stream, () => {});
});

console.log(`${tun.name} is up`);
```

- `wire.tun()` makes a TUN device: an interface whose other end is this process. It is a stream of packets that start at the IP header: what the system routes to the device is read from it, what is written to it the system receives. `name` and `mtu` are the other options.
- With the address `198.18.0.1/15` the system sends everything for `198.18.0.0/15` to the device by itself. Any other destination needs a route: `ip route add 93.184.216.34 dev tun0` on Linux, `route add -host 93.184.216.34 -interface utun4` on macOS. The proxy itself must stay reachable without the device.
- `tun.tcpip()` is TCP and UDP in this process. It answers for every address, so a connection to anywhere that reaches the device arrives as `connection`, with `src` and `dst` as `{ ip, port }`. `accept()` completes the handshake and gives the bytes as a stream, `refuse()` answers with a reset, as a closed port does.
- The handshake waits until `accept()`, so the program that connects learns about a destination the proxy cannot reach as a refused connection and not as one that opened and broke.
- UDP arrives as `stack.on('datagram', ({ src, dst, data }) => ...)`, and `stack.send({ src, dst, data })` sends a datagram to the system from any address.
- IPv4 only. Linux and macOS, as root.

The same thing ready-made is the script `tun2socks`: `otw -s tun2socks 127.0.0.1:1080` as a command, the first argument being the same as `proxy` and the other options given as `--name value`; `Scripts.tun2socks` in the `otw` shell; `import { tun2socks } from 'over-the-wire/scripts'` in a program. The proxy is `host:port` or `socks5://user:password@host:port`. It also carries UDP, through a UDP association of the proxy that is dropped after `idle` milliseconds of silence. `tun2socks(wire, { proxy: '127.0.0.1:1080' })` gives a [run](./scripts.md), which emits `device` with `{ name, address }`, then `connect` with `{ src, dst }`, `close` with `{ src, dst, sent, received }` and `refused` with `{ src, dst, reason }`; it runs until `stop()`.
