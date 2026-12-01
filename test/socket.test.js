import { strict as assert } from 'node:assert';
import test from 'node:test';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import socketModule from '#lib/socket';
const { Socket, SockAddr, AF_INET, SOCK_DGRAM } = socketModule;
import { SocketStream } from '#lib/socketStream';
import { Packet } from '#lib/packet';
import { LinkLayerType } from '#lib/enums';

const LOOPBACK = '127.0.0.1';
const firstPort = 40000 + (process.pid % 20000);

const nextEvent = (emitter, name, timeoutMs = 2000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    reject(new Error(`No "${name}" event within ${timeoutMs} ms`));
  }, timeoutMs);

  emitter.once(name, (...args) => {
    clearTimeout(timer);
    resolve(args);
  });
});

test('UDP sockets over loopback', async () => {
  const server = new Socket(AF_INET, SOCK_DGRAM, 0);
  const client = new Socket(AF_INET, SOCK_DGRAM, 0);
  const errors = [];

  server.on('error', err => errors.push(err));
  client.on('error', err => errors.push(err));

  server.bind(new SockAddr({ ip: LOOPBACK, port: firstPort }));
  client.bind(new SockAddr({ ip: LOOPBACK, port: firstPort + 1 }));

  server.resume();
  client.resume();

  try {
    const received = nextEvent(server, 'data');
    client.write(Buffer.from('ping'), new SockAddr({ ip: LOOPBACK, port: firstPort }));

    const [request, sender] = await received;
    assert.equal(request.toString(), 'ping');
    assert.equal(sender.ip, LOOPBACK);
    assert.equal(sender.port, firstPort + 1);

    server.connect(new SockAddr({ ip: LOOPBACK, port: firstPort + 1 }));

    const replied = nextEvent(client, 'data');
    server.write(Buffer.from('pong'));

    const [reply, replier] = await replied;
    assert.equal(reply.toString(), 'pong');
    assert.equal(replier.port, firstPort);

    assert.deepEqual(errors, []);
  }
  finally {
    server.close();
    client.close();
  }

  assert.throws(() => client.write(Buffer.from('late'), new SockAddr({ ip: LOOPBACK, port: firstPort })), /closed/);
  assert.doesNotThrow(() => client.close());
});

test('a write without a destination is left to the system, which refuses it for a socket that needs one', () => {
  const socket = new Socket(AF_INET, SOCK_DGRAM, 0);

  try {
    assert.throws(() => socket.write(Buffer.from('x')), /Destination address required/);
    assert.throws(() => socket.write('not a buffer', new SockAddr({ ip: LOOPBACK, port: firstPort })), /Buffer/);
  }
  finally {
    socket.close();
  }
});

test('SocketStream: packets over loopback UDP', async () => {

  const serverPort = firstPort + 10;
  const clientPort = firstPort + 11;

  const server = new SocketStream({
    domain: AF_INET,
    type: SOCK_DGRAM,
    bind: { ip: LOOPBACK, port: serverPort },
  });

  const client = new SocketStream({
    domain: AF_INET,
    type: SOCK_DGRAM,
    bind: { ip: LOOPBACK, port: clientPort },
    to: { ip: LOOPBACK, port: serverPort },
  });

  try {
    const requests = [];
    const twoRequests = new Promise((resolve) => {
      server.on('data', (pkt) => {
        requests.push(pkt);
        if (requests.length === 2) {
          resolve();
        }
      });
    });

    client.cork();
    client.write(Buffer.from('first'));
    client.write({ data: Buffer.from('second'), to: { ip: LOOPBACK, port: serverPort } });
    client.uncork();

    await twoRequests;

    const [first, second] = requests;
    assert.ok(first instanceof Packet);
    assert.deepEqual(requests.map(pkt => pkt.buffer.toString()).sort(), ['first', 'second']);
    assert.equal(first.peer.ip, LOOPBACK);
    assert.equal(first.peer.port, clientPort);
    assert.deepEqual(Object.keys(first.layers), ['Payload']);
    assert.equal(typeof second.timestamp.ns, 'bigint');

    const reply = nextEvent(client, 'data');
    const replyPacket = new Packet({ buffer: Buffer.from('reply'), iface: server.iface, peer: first.peer });
    await new Promise((resolve, reject) => {
      server.write(replyPacket, (err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });

    const [received] = await reply;
    assert.equal(received.buffer.toString(), 'reply');
    assert.equal(received.peer.port, serverPort);
  }
  finally {
    server.destroy();
    client.destroy();
  }
});

test('SocketStream: writing without a destination fails that write', async () => {

  const stream = new SocketStream({ domain: AF_INET, type: SOCK_DGRAM });
  const failure = nextEvent(stream, 'error');

  stream.write(Buffer.from('nowhere'));

  const [err] = await failure;
  assert.match(err.message, /No destination/);
  stream.destroy();
});

test('Packets that start at the IP header', () => {

  const built = new Packet({ iface: { linktype: 1 } })
    .ethernet({})
    .ipv4({ src: '10.0.0.1', dst: '10.0.0.2' })
    .udp({ src: 1, dst: 2 });

  const fromRawSocket = new Packet({
    buffer: built.buffer.subarray(14),
    iface: { linktype: LinkLayerType.LINKTYPE_IPV4 },
  });

  assert.deepEqual(Object.keys(fromRawSocket.layers), ['IPv4', 'UDP']);
  assert.equal(fromRawSocket.layers.IPv4.dst, '10.0.0.2');
});

test('a stream socket connects without blocking and says when it is established', async () => {
  const received = [];

  const server = net.createServer((connection) => {
    connection.on('data', chunk => received.push(chunk));
  });

  await new Promise((resolve) => {
    server.listen(0, LOOPBACK, resolve);
  });

  const client = new SocketStream({ domain: AF_INET, type: socketModule.SOCK_STREAM });

  try {
    client.connect({ ip: LOOPBACK, port: server.address().port });

    assert.equal(await client.established, client);

    await new Promise((resolve, reject) => {
      client.write(Buffer.from('hello'), (err) => {
        if (err) {
          reject(err);
          return;
        }

        resolve();
      });
    });

    for (let attempt = 0; attempt < 100 && received.length === 0; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }

    assert.equal(Buffer.concat(received).toString(), 'hello');
  }
  finally {
    client.destroy();
    server.close();
  }
});

test('a connection the peer refuses rejects with the reason of the system', async () => {
  const server = net.createServer();

  await new Promise((resolve) => {
    server.listen(0, LOOPBACK, resolve);
  });

  const { port } = server.address();

  await new Promise((resolve) => {
    server.close(resolve);
  });

  const client = new SocketStream({ domain: AF_INET, type: socketModule.SOCK_STREAM });

  const connecting = async () => {
    client.connect({ ip: LOOPBACK, port });
    await client.established;
  };

  try {
    await assert.rejects(connecting(), /Connection refused/);
  }
  finally {
    client.destroy();
  }
});

test('an address the library has no shape for is a whole sockaddr in bytes', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otw-'));

  const familyAndPath = (file) => {
    const header = Buffer.alloc(2);

    if (process.platform === 'darwin') {
      header[0] = header.length + file.length + 1;
      header[1] = socketModule.AF_UNIX;
    }
    else {
      new Uint16Array(header.buffer, header.byteOffset, 1)[0] = socketModule.AF_UNIX;
    }

    return Buffer.concat([header, Buffer.from(`${file}\0`)]);
  };

  const unixAddressing = {
    destinationRequired: true,
    encode: file => new SockAddr({ raw: familyAndPath(file) }),
    decode: (address) => {
      const raw = address.toBuffer();
      const end = raw.indexOf(0, 2);
      return raw.subarray(2, end === -1 ? raw.length : end).toString();
    },
  };

  const serverPath = path.join(directory, 'server');
  const clientPath = path.join(directory, 'client');

  const address = new SockAddr({ raw: familyAndPath(serverPath) });

  assert.equal(address.domain, socketModule.AF_UNIX);
  assert.deepEqual(address.toBuffer(), familyAndPath(serverPath));
  assert.throws(() => new SockAddr({ raw: Buffer.alloc(1) }), /whole sockaddr/);

  const server = new SocketStream({ domain: socketModule.AF_UNIX, type: SOCK_DGRAM, addressing: unixAddressing, bind: serverPath });
  const client = new SocketStream({ domain: socketModule.AF_UNIX, type: SOCK_DGRAM, addressing: unixAddressing, bind: clientPath, to: serverPath });

  try {
    const request = server.expect(() => true, { timeout: 2000 });
    client.write(Buffer.from('ping'));

    const packet = await request;

    assert.equal(packet.buffer.toString(), 'ping');
    assert.equal(packet.peer, clientPath);

    const reply = client.expect(() => true, { timeout: 2000 });
    server.write({ data: Buffer.from('pong'), to: packet.peer });

    assert.equal((await reply).buffer.toString(), 'pong');
  }
  finally {
    server.destroy();
    client.destroy();
    fs.rmSync(directory, { recursive: true });
  }
});

test('what a socket delivers can start at a layer of its own', async () => {
  const delivered = new SocketStream({ domain: AF_INET, type: SOCK_DGRAM, delivers: { linktype: LinkLayerType.LINKTYPE_USER0, startsAt: 'ICMP' }, bind: { ip: LOOPBACK, port: firstPort + 40 } });
  const sender = new SocketStream({ domain: AF_INET, type: SOCK_DGRAM, to: { ip: LOOPBACK, port: firstPort + 40 } });

  try {
    const arrived = delivered.expect(() => true, { timeout: 2000 });
    sender.write(new Packet({ iface: { linktype: LinkLayerType.LINKTYPE_USER0 } }).icmp({ type: 8, id: 7, sequence: 9 }));

    const packet = await arrived;

    const echo = packet.layers.ICMP.toObject();

    assert.equal(echo.id, 7);
    assert.equal(echo.sequence, 9);
  }
  finally {
    delivered.destroy();
    sender.destroy();
  }
});
