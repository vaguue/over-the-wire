import net from 'node:net';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { pipeline } from 'node:stream';

export const options = {
  description: 'Send the TCP and UDP traffic routed to a TUN device through a SOCKS5 proxy.',
  protocols: ['ipv4'],
  supported_os: ['linux', 'mac'],
  args: {
    proxy: { required: true },
    address: { default: '198.18.0.1/15' },
    name: {},
    mtu: { default: 1500 },
    idle: { default: 60000 },
  },
  events: {
    device: ['name', 'address'],
    connect: ['src', 'dst'],
    close: ['src', 'dst', 'sent', 'received'],
    refused: ['src', 'dst', 'reason'],
    done: ['connections', 'refused', 'datagrams'],
  },
};

const SOCKS_VERSION = 5;
const DEFAULT_PORT = 1080;
const NO_AUTHENTICATION = 0;
const USERNAME_AND_PASSWORD = 2;
const NO_ACCEPTABLE_METHOD = 0xff;
const USERNAME_AND_PASSWORD_VERSION = 1;
const COMMAND_CONNECT = 1;
const COMMAND_UDP_ASSOCIATE = 3;
const ADDRESS_IPV4 = 1;
const ADDRESS_NAME = 3;
const ADDRESS_IPV6 = 4;
const IPV4_LENGTH = 4;
const IPV6_LENGTH = 16;
const PORT_LENGTH = 2;
const UDP_HEADER_LENGTH = 10;
const ANY_ENDPOINT = { ip: '0.0.0.0', port: 0 };
const UNSPECIFIED = ['0.0.0.0', '::'];

const REPLIES = {
  1: 'general failure',
  2: 'connection not allowed',
  3: 'network unreachable',
  4: 'host unreachable',
  5: 'connection refused',
  6: 'TTL expired',
  7: 'command not supported',
  8: 'address type not supported',
};

const proxyOf = (text) => {
  const url = new URL(String(text).includes('://') ? text : `socks5://${text}`);

  if (url.protocol !== 'socks5:' && url.protocol !== 'socks5h:') {
    throw new Error(`tun2socks needs a SOCKS5 proxy, ${text} is not one`);
  }

  return {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port === '' ? DEFAULT_PORT : Number(url.port),
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
};

const take = async (socket, size) => {
  while (true) {
    const bytes = socket.read(size);

    if (bytes !== null && bytes.length === size) {
      return bytes;
    }

    if (bytes !== null || socket.readableEnded || socket.destroyed) {
      throw new Error('the proxy closed the connection');
    }

    await once(socket, 'readable');
  }
};

const endpointBytes = ({ ip, port }) => {
  return Buffer.from([ADDRESS_IPV4, ...ip.split('.').map(Number), port >> 8, port & 0xff]);
};

const logIn = async (socket, { username, password }) => {
  const methods = username === '' ? [NO_AUTHENTICATION] : [NO_AUTHENTICATION, USERNAME_AND_PASSWORD];

  socket.write(Buffer.from([SOCKS_VERSION, methods.length, ...methods]));

  const [version, method] = await take(socket, 2);

  if (version !== SOCKS_VERSION) {
    throw new Error('the proxy does not speak SOCKS5');
  }

  if (method === NO_ACCEPTABLE_METHOD || !methods.includes(method)) {
    throw new Error(username === '' ? 'the proxy wants a username and a password' : 'the proxy accepts no username and password');
  }

  if (method === USERNAME_AND_PASSWORD) {
    const name = Buffer.from(username);
    const secret = Buffer.from(password);

    socket.write(Buffer.concat([Buffer.from([USERNAME_AND_PASSWORD_VERSION, name.length]), name, Buffer.from([secret.length]), secret]));

    const [, status] = await take(socket, 2);

    if (status !== 0) {
      throw new Error('the proxy rejected the username and the password');
    }
  }
};

const ask = async (socket, command, endpoint) => {
  socket.write(Buffer.concat([Buffer.from([SOCKS_VERSION, command, 0]), endpointBytes(endpoint)]));

  const [, status, , type] = await take(socket, 4);

  if (status !== 0) {
    throw new Error(REPLIES[status] ?? `the proxy answered ${status}`);
  }

  let ip = null;

  if (type === ADDRESS_IPV4) {
    ip = [...await take(socket, IPV4_LENGTH)].join('.');
  }
  else if (type === ADDRESS_IPV6) {
    ip = (await take(socket, IPV6_LENGTH)).toString('hex').match(/.{4}/g).join(':');
  }
  else if (type === ADDRESS_NAME) {
    const [length] = await take(socket, 1);

    ip = String(await take(socket, length));
  }
  else {
    throw new Error('the proxy answered with an address of an unknown type');
  }

  return { ip, port: (await take(socket, PORT_LENGTH)).readUInt16BE(0) };
};

const through = async (proxy, command, endpoint, opened) => {
  const socket = net.connect({ host: proxy.host, port: proxy.port });

  opened.add(socket);

  socket.once('close', () => {
    opened.delete(socket);
  });

  try {
    socket.setNoDelay(true);
    await once(socket, 'connect');
    await logIn(socket, proxy);

    return { socket, bound: await ask(socket, command, endpoint) };
  }
  catch (err) {
    socket.destroy();
    throw err;
  }
};

const associate = async (proxy, opened) => {
  const { socket: control, bound } = await through(proxy, COMMAND_UDP_ASSOCIATE, ANY_ENDPOINT, opened);
  const host = UNSPECIFIED.includes(bound.ip) ? proxy.host : bound.ip;
  const relay = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');

  control.resume();

  return { control, relay, host, port: bound.port };
};

export function setup(wire, { address, name, mtu }) {
  this.opened = new Set();
  this.associations = new Map();
  this.device = wire.tun({ address, name, mtu });
  this.stack = this.device.tcpip();
}

export default async function tun2socks(wire, { proxy, address, idle }) {
  const server = proxyOf(proxy);
  const totals = { connections: 0, refused: 0, datagrams: 0 };

  const forget = (key) => {
    const association = this.associations.get(key);

    this.associations.delete(key);

    association?.then(({ control, relay, timer }) => {
      clearTimeout(timer);
      control.destroy();
      relay.close();
    }).catch(() => {});
  };

  const associationOf = (src) => {
    const key = `${src.ip}:${src.port}`;

    if (this.associations.has(key)) {
      return this.associations.get(key);
    }

    const association = associate(server, this.opened).then((made) => {
      made.timer = setTimeout(forget, idle, key);

      made.relay.on('message', (message) => {
        const [, , fragment, type] = message;

        if (message.length < UDP_HEADER_LENGTH || fragment !== 0 || type !== ADDRESS_IPV4) {
          return;
        }

        made.timer.refresh();

        this.stack.send({
          src: { ip: [...message.subarray(4, 8)].join('.'), port: message.readUInt16BE(8) },
          dst: src,
          data: message.subarray(UDP_HEADER_LENGTH),
        });
      });

      made.relay.once('error', () => {
        forget(key);
      });

      made.control.once('close', () => {
        forget(key);
      });

      return made;
    });

    this.associations.set(key, association);

    return association;
  };

  this.stack.on('connection', async (connection) => {
    const { src, dst } = connection;
    let upstream = null;

    try {
      ({ socket: upstream } = await through(server, COMMAND_CONNECT, dst, this.opened));
    }
    catch (err) {
      totals.refused++;
      connection.refuse();
      this.emit('refused', { src, dst, reason: err.message });
      return;
    }

    totals.connections++;
    this.emit('connect', { src, dst });

    const stream = connection.accept();

    stream.once('close', () => {
      this.emit('close', { src, dst, sent: stream.bytesReceived, received: stream.bytesSent });
    });

    pipeline(stream, upstream, () => {});
    pipeline(upstream, stream, () => {});
  });

  this.stack.on('datagram', ({ src, dst, data }) => {
    totals.datagrams++;

    associationOf(src).then(({ relay, host, port, timer }) => {
      timer.refresh();
      relay.send([Buffer.from([0, 0, 0]), endpointBytes(dst), data], port, host);
    }).catch((err) => {
      this.associations.delete(`${src.ip}:${src.port}`);
      this.emit('refused', { src, dst, reason: err.message });
    });
  });

  this.emit('device', { name: this.device.name, address });

  await new Promise((resolve, reject) => {
    this.device.once('close', resolve);
    this.device.once('error', reject);
    this.signal.addEventListener('abort', resolve, { once: true });

    if (this.signal.aborted) {
      resolve();
    }
  });

  this.emit('done', totals);
}

export function teardown() {
  for (const association of this.associations?.values() ?? []) {
    association.then(({ relay, timer }) => {
      clearTimeout(timer);
      relay.close();
    }).catch(() => {});
  }

  this.stack?.close();
  this.device?.destroy();

  for (const socket of this.opened ?? []) {
    socket.destroy();
  }
}
