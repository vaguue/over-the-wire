import { strict as assert } from 'node:assert';
import test from 'node:test';
import net from 'node:net';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

import { Packet, Wire, Tun, Tcpip, LinkLayerType, tcp } from '#lib/index';
import { tun2socks } from 'over-the-wire/scripts';
import { usageOf } from '#lib/scripts/arguments';
import { catalogue } from '#lib/scripts/catalogue';
import { unsupportedReason } from '#lib/scripts/support';

const IPV4 = { linktype: LinkLayerType.LINKTYPE_IPV4 };
const SYSTEM = { ip: '198.18.0.1', port: 40000 };
const FAR = { ip: '93.184.216.34', port: 80 };
const PEER_WINDOW = 65535;
const PEER_MSS = 1460;
const FIRST_RETRANSMISSION_MS = 200;
const LOOPBACK = '127.0.0.1';

const systemDevice = () => {
  const device = {
    name: 'tun9',
    opened: null,
    written: [],
    full: false,
    closed: false,
    onPacket: null,
    start(onPacket) {
      device.onPacket = onPacket;
    },
    stop() {
      device.onPacket = null;
    },
    write(buffer) {
      if (device.full) {
        return false;
      }

      device.written.push(Buffer.from(buffer));
      return true;
    },
    close() {
      device.closed = true;
    },
  };

  return device;
};

const tunOver = (device, options = {}) => {
  return new Tun({
    ...options,
    open: (deviceOptions) => {
      device.opened = deviceOptions;
      return device;
    },
  });
};

const until = async (condition, { timeout = 2000 } = {}) => {
  const deadline = Date.now() + timeout;

  while (!condition()) {
    assert.ok(Date.now() < deadline, 'Timed out waiting');
    await sleep(2);
  }
};

const flagsOf = (segment) => {
  return Object.entries(segment.toObject().flags).filter(([, set]) => set === 1).map(([name]) => name).sort().join('+');
};

class System {
  constructor(device, { src = SYSTEM, dst = FAR, window = PEER_WINDOW } = {}) {
    this.device = device;
    this.src = src;
    this.dst = dst;
    this.window = window;
    this.seq = 1000;
    this.ack = 0;
    this.read = 0;
    this.received = [];
    this.finished = false;
    this.wasReset = false;
    this.acknowledging = true;
  }

  async deliver(buffer) {
    await until(() => this.device.onPacket !== null);
    this.device.onPacket(buffer);
  }

  async send(fields, data = null) {
    const packet = new Packet({ iface: IPV4 })
      .ipv4({ src: this.src.ip, dst: this.dst.ip })
      .tcp({ src: this.src.port, dst: this.dst.port, seq: this.seq, ack: this.ack, windowSize: this.window, ...fields });

    await this.deliver((data === null ? packet : packet.payload({ data })).buffer);
  }

  segments() {
    const fresh = this.device.written.slice(this.read).map(buffer => new Packet({ buffer, iface: IPV4 }));

    this.read = this.device.written.length;

    return fresh.filter(({ layers }) => layers.TCP !== undefined && layers.TCP.dst === this.src.port && layers.IPv4.src === this.dst.ip);
  }

  async take() {
    const taken = [];

    for (const packet of this.segments()) {
      const segment = packet.layers.TCP;
      const data = packet.buffer.subarray(packet.layers.IPv4.length + segment.length);

      taken.push({ flags: flagsOf(segment), seq: segment.seq, ack: segment.ack, windowSize: segment.windowSize, data, options: segment.toObject().options });

      if (segment.rstFlag === 1) {
        this.wasReset = true;
        continue;
      }

      if (segment.synFlag === 1) {
        this.ack = (segment.seq + 1) >>> 0;
        continue;
      }

      if (segment.seq !== this.ack) {
        continue;
      }

      if (data.length > 0) {
        this.received.push(Buffer.from(data));
        this.ack = (this.ack + data.length) >>> 0;
      }

      if (segment.finFlag === 1) {
        this.ack = (this.ack + 1) >>> 0;
        this.finished = true;
      }

      if (this.acknowledging && (data.length > 0 || segment.finFlag === 1)) {
        await this.send({ flags: { ack: 1 } });
      }
    }

    return taken;
  }

  async open() {
    await this.send({
      flags: { syn: 1 },
      options: [
        { type: tcp.OPTION_MSS, value: Buffer.from([PEER_MSS >> 8, PEER_MSS & 0xff]) },
        { type: tcp.OPTION_WINDOW_SCALE, value: Buffer.from([0]) },
      ],
    });

    this.seq++;
  }

  async write(data) {
    await this.send({ flags: { ack: 1, psh: 1 } }, data);
    this.seq += data.length;
  }

  async end() {
    await this.send({ flags: { ack: 1, fin: 1 } });
    this.seq++;
  }

  async reads(size) {
    const pieces = () => Buffer.concat(this.received);

    await untilAsync(async () => {
      await this.take();
      return pieces().length >= size;
    });

    return pieces();
  }
}

const untilAsync = async (condition, { timeout = 3000 } = {}) => {
  const deadline = Date.now() + timeout;

  while (!(await condition())) {
    assert.ok(Date.now() < deadline, 'Timed out waiting');
    await sleep(2);
  }
};

const offerOf = async (system) => {
  let offer = null;

  await untilAsync(async () => {
    offer = (await system.take()).find(({ flags }) => flags === 'ack+syn') ?? null;
    return offer !== null;
  });

  await system.send({ flags: { ack: 1 } });

  return offer;
};

const stackOver = (options = {}) => {
  const device = systemDevice();
  const tun = tunOver(device, { address: '198.18.0.1/15' });
  const stack = tun.tcpip(options);

  return { device, tun, stack };
};

const accepted = async (stack, system) => {
  const arrival = once(stack, 'connection');

  await system.open();

  const [connection] = await arrival;
  const stream = connection.accept();
  const offer = await offerOf(system);

  return { connection, stream, offer };
};

const collected = (stream) => {
  const chunks = [];

  stream.on('data', (chunk) => {
    chunks.push(chunk);
  });

  return () => Buffer.concat(chunks);
};

test('Tun: opens the device with the address split into its parts, and names itself after it', () => {
  const device = systemDevice();
  const tun = tunOver(device, { name: 'tun9', address: '198.18.0.1/15', mtu: 1400 });

  assert.deepEqual(device.opened, { name: 'tun9', address: '198.18.0.1', prefixLength: 15, mtu: 1400 });
  assert.equal(tun.name, 'tun9');
  assert.match(String(tun[Symbol.for('nodejs.util.inspect.custom')]()), /^<Tun tun9 \| 198\.18\.0\.1\/15 \| open>$/);
  assert.throws(() => tunOver(systemDevice(), { address: '198.18.0.1/40' }), /Not an IPv4 address with a prefix length: 198\.18\.0\.1\/40/);

  tun.destroy();
});

test('Tun: packets of the system are read as packets that start at IP, written ones reach the system', async () => {
  const device = systemDevice();
  const tun = tunOver(device);
  const arrived = once(tun, 'data');
  const echo = new Packet({ iface: IPV4 }).ipv4({ src: SYSTEM.ip, dst: FAR.ip }).udp({ src: 5000, dst: 53 }).payload({ data: Buffer.from('question') });

  await until(() => device.onPacket !== null);
  device.onPacket(echo.buffer);

  const [packet] = await arrived;

  assert.equal(packet.layers.IPv4.dst, FAR.ip);
  assert.equal(packet.layers.UDP.dst, 53);
  assert.equal(packet.iface.name, 'tun9');

  tun.write(echo);
  tun.write(echo.buffer);
  await until(() => device.written.length === 2);
  assert.deepEqual(device.written[0], echo.buffer);

  device.full = true;
  tun.write(echo.buffer);
  await until(() => tun.dropped === 1);

  tun.destroy();
  await once(tun, 'close');
  assert.equal(device.closed, true);
});

test('wire.tun(): the device is closed with the wire', async () => {
  const device = systemDevice();
  const wire = new Wire({ system: { openTun: (options) => tunOver(device, options) } });
  const tun = wire.tun({ address: '198.18.0.1/15' });

  assert.equal(device.opened.address, '198.18.0.1');

  wire.close();
  await once(tun, 'close');
  assert.equal(device.closed, true);
});

test('Tcpip: a connection of the system is offered, accepted and carries bytes both ways', async () => {
  const { device, tun, stack } = stackOver();
  const system = new System(device);
  const { connection, stream, offer } = await accepted(stack, system);
  const bytes = collected(stream);

  assert.deepEqual(connection.src, SYSTEM);
  assert.deepEqual(connection.dst, FAR);
  assert.equal(offer.ack, 1001);
  assert.deepEqual(offer.options.find(({ type }) => type === tcp.OPTION_MSS).value, Buffer.from([1460 >> 8, 1460 & 0xff]));
  assert.ok(offer.options.some(({ type }) => type === tcp.OPTION_WINDOW_SCALE));

  await system.write(Buffer.from('GET / HTTP/1.1\r\n\r\n'));
  await until(() => bytes().length === 18);
  assert.equal(String(bytes()), 'GET / HTTP/1.1\r\n\r\n');

  stream.write('HTTP/1.1 200 OK\r\n\r\n');
  assert.equal(String(await system.reads(19)), 'HTTP/1.1 200 OK\r\n\r\n');
  assert.equal(stream.bytesReceived, 18);
  assert.equal(stream.bytesSent, 19);

  await system.end();
  await once(stream, 'end');
  stream.end();
  await untilAsync(async () => {
    await system.take();
    return system.finished;
  });
  await once(stream, 'close');

  assert.equal(stack.connections.size, 0);
  assert.equal(system.wasReset, false);

  tun.destroy();
});

test('Tcpip: a connection is refused with a reset, and so is one that nobody listens for', async () => {
  const { device, tun, stack } = stackOver();
  const unheard = new System(device, { src: { ip: SYSTEM.ip, port: 40001 } });

  await unheard.open();
  await untilAsync(async () => {
    await unheard.take();
    return unheard.wasReset;
  });

  stack.on('connection', (connection) => {
    connection.refuse();
  });

  const refused = new System(device);

  await refused.open();

  let reset = null;

  await untilAsync(async () => {
    reset = (await refused.take()).find(({ flags }) => flags === 'ack+rst') ?? null;
    return reset !== null;
  });

  assert.equal(reset.ack, 1001);
  assert.equal(stack.connections.size, 0);

  tun.destroy();
});

test('Tcpip: writes are cut into segments, stay within the window of the system and are sent again when not acknowledged', async () => {
  const { device, tun, stack } = stackOver();
  const system = new System(device, { window: 3000 });
  const { stream } = await accepted(stack, system);
  const body = Buffer.alloc(10000, 0x61);

  system.acknowledging = false;
  stream.write(body);
  await sleep(20);

  const first = (await system.take()).filter(({ data }) => data.length > 0);

  assert.deepEqual(first.map(({ data }) => data.length), [1460, 1460, 80]);

  system.received.length = 0;
  system.ack = first[0].seq;

  await sleep(FIRST_RETRANSMISSION_MS + 100);

  const again = (await system.take()).filter(({ data }) => data.length > 0);

  assert.equal(again[0].seq, first[0].seq);
  assert.equal(again[0].data.length, 1460);

  system.acknowledging = true;
  system.window = PEER_WINDOW;
  system.received.length = 0;
  system.ack = first[0].seq;
  await system.send({ flags: { ack: 1 } });

  assert.deepEqual(await system.reads(10000), body);

  tun.destroy();
});

test('Tcpip: bytes out of order are not delivered, bytes seen before are acknowledged again', async () => {
  const { device, tun, stack } = stackOver();
  const system = new System(device);
  const { stream } = await accepted(stack, system);
  const bytes = collected(stream);

  system.seq += 5;
  await system.send({ flags: { ack: 1 } }, Buffer.from('world'));

  let answer = null;

  await untilAsync(async () => {
    answer = (await system.take()).at(-1) ?? answer;
    return answer !== null;
  });

  assert.equal(answer.ack, 1001);
  assert.equal(bytes().length, 0);

  system.seq -= 5;
  await system.write(Buffer.from('hello'));
  await system.write(Buffer.from('world'));
  await until(() => bytes().length === 10);

  system.seq -= 5;
  await system.send({ flags: { ack: 1 } }, Buffer.from('world'));
  await sleep(20);

  assert.equal(String(bytes()), 'helloworld');
  assert.equal((await system.take()).at(-1).ack, 1011);

  tun.destroy();
});

test('Tcpip: a reader that is behind closes the window, and reading opens it again', async () => {
  const { device, tun, stack } = stackOver({ receiveBuffer: 4000 });
  const system = new System(device);
  const { stream } = await accepted(stack, system);

  await system.write(Buffer.alloc(1460, 1));
  await system.write(Buffer.alloc(1460, 2));
  await system.write(Buffer.alloc(1460, 3));

  let last = null;

  await untilAsync(async () => {
    last = (await system.take()).at(-1) ?? last;
    return last !== null && last.ack === 1001 + 4000;
  });

  assert.equal(last.windowSize, 0);
  assert.equal(stream.readableLength, 4000);

  assert.equal(stream.read(4000).length, 4000);

  await untilAsync(async () => {
    last = (await system.take()).at(-1) ?? last;
    return last.windowSize > 0;
  });

  assert.equal(last.windowSize, 4000);

  tun.destroy();
});

test('Tcpip: a reset of the system fails the stream, destroying the stream resets the system', async () => {
  const { device, tun, stack } = stackOver();
  const system = new System(device);
  const { stream } = await accepted(stack, system);
  const failed = once(stream, 'error');

  await system.send({ flags: { rst: 1 } });

  const [err] = await failed;

  assert.equal(err.code, 'ECONNRESET');
  assert.equal(stack.connections.size, 0);
  assert.equal(system.wasReset, false);

  const other = new System(device, { src: { ip: SYSTEM.ip, port: 40002 } });
  const { stream: abandoned } = await accepted(stack, other);

  abandoned.destroy();
  await untilAsync(async () => {
    await other.take();
    return other.wasReset;
  });

  await other.write(Buffer.from('late'));

  let reset = null;

  await untilAsync(async () => {
    reset = (await other.take()).find(({ flags }) => flags === 'rst') ?? null;
    return reset !== null;
  });

  tun.destroy();
});

test('Tcpip: datagrams of the system are emitted, datagrams sent reach the system', async () => {
  const { device, tun, stack } = stackOver({ mtu: 1500 });
  const arrived = once(stack, 'datagram');
  const question = new Packet({ iface: IPV4 }).ipv4({ src: SYSTEM.ip, dst: '8.8.8.8' }).udp({ src: 5353, dst: 53 }).payload({ data: Buffer.from('question') });

  await until(() => device.onPacket !== null);
  device.onPacket(question.buffer);

  const [{ src, dst, data }] = await arrived;

  assert.deepEqual(src, { ip: SYSTEM.ip, port: 5353 });
  assert.deepEqual(dst, { ip: '8.8.8.8', port: 53 });
  assert.equal(String(data), 'question');

  assert.equal(stack.send({ src: dst, dst: src, data: Buffer.from('answer') }), true);
  await until(() => device.written.length === 1);

  const answer = new Packet({ buffer: device.written[0], iface: IPV4 });

  assert.equal(answer.layers.IPv4.src, '8.8.8.8');
  assert.equal(answer.layers.IPv4.dst, SYSTEM.ip);
  assert.equal(answer.layers.UDP.src, 53);
  assert.equal(answer.layers.UDP.dst, 5353);
  assert.equal(String(answer.buffer.subarray(28)), 'answer');

  assert.equal(stack.send({ src: dst, dst: src, data: Buffer.alloc(1473) }), false);
  assert.equal(stack.oversized, 1);

  tun.destroy();
});

const take = async (socket, size) => {
  while (true) {
    const bytes = socket.read(size);

    if (bytes !== null) {
      return bytes;
    }

    await once(socket, 'readable');
  }
};

const proxy = async ({ credentials = null, unreachable = [] } = {}) => {
  const seen = { connects: [], datagrams: [], logins: [] };
  const sockets = new Set();
  const relays = new Set();

  const server = net.createServer(async (client) => {
    sockets.add(client);
    client.on('error', () => {});

    const [, count] = await take(client, 2);
    const methods = [...await take(client, count)];

    if (credentials !== null) {
      if (!methods.includes(2)) {
        client.end(Buffer.from([5, 0xff]));
        return;
      }

      client.write(Buffer.from([5, 2]));

      const [, nameLength] = await take(client, 2);
      const name = String(await take(client, nameLength));
      const [secretLength] = await take(client, 1);
      const secret = String(await take(client, secretLength));
      const known = `${name}:${secret}` === credentials;

      seen.logins.push(`${name}:${secret}`);
      client.write(Buffer.from([1, known ? 0 : 1]));

      if (!known) {
        client.end();
        return;
      }
    }
    else {
      client.write(Buffer.from([5, 0]));
    }

    const [, command] = await take(client, 4);
    const ip = [...await take(client, 4)].join('.');
    const port = (await take(client, 2)).readUInt16BE(0);

    if (command === 1 && unreachable.includes(port)) {
      client.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]));
      return;
    }

    if (command === 1) {
      seen.connects.push({ ip, port });
      client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));

      client.on('data', (chunk) => {
        client.write(Buffer.from(String(chunk).toUpperCase()));
      });

      client.on('end', () => {
        client.end('BYE');
      });

      return;
    }

    const relay = dgram.createSocket('udp4');

    relays.add(relay);

    relay.on('message', (message, from) => {
      const header = message.subarray(0, 10);

      seen.datagrams.push({ ip: [...message.subarray(4, 8)].join('.'), port: message.readUInt16BE(8), data: String(message.subarray(10)) });
      relay.send(Buffer.concat([header, Buffer.from('re:'), message.subarray(10)]), from.port, from.address);
    });

    relay.bind(0, LOOPBACK, () => {
      const { port: relayPort } = relay.address();

      client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, relayPort >> 8, relayPort & 0xff]));
    });

    client.resume();
  });

  server.listen(0, LOOPBACK);
  await once(server, 'listening');

  return {
    seen,
    address: `${LOOPBACK}:${server.address().port}`,
    close: () => {
      for (const socket of sockets) {
        socket.destroy();
      }

      for (const relay of relays) {
        relay.close();
      }

      server.close();
    },
  };
};

const scriptOver = (device, args) => {
  const wire = new Wire({ system: { openTun: (options) => tunOver(device, options) } });
  const run = tun2socks(wire, args);
  const events = [];

  for (const event of ['device', 'connect', 'refused', 'close', 'done']) {
    run.on(event, (data) => {
      events.push({ event, ...data });
    });
  }

  return { wire, run, events };
};

test('tun2socks: a connection of the system goes through the proxy to where it was meant to go', async () => {
  const socks = await proxy();
  const device = systemDevice();
  const { wire, run, events } = scriptOver(device, { proxy: socks.address });
  const system = new System(device);

  await until(() => events.length === 1);
  assert.deepEqual(events[0], { event: 'device', name: 'tun9', address: '198.18.0.1/15' });
  assert.deepEqual(device.opened, { address: '198.18.0.1', prefixLength: 15, mtu: 1500 });

  await system.open();
  await offerOf(system);
  assert.deepEqual(socks.seen.connects, [FAR]);

  await system.write(Buffer.from('hello'));
  assert.equal(String(await system.reads(5)), 'HELLO');

  await system.end();
  assert.equal(String(await system.reads(8)), 'HELLOBYE');
  await until(() => events.some(({ event }) => event === 'close'));

  assert.deepEqual(events.find(({ event }) => event === 'connect'), { event: 'connect', src: SYSTEM, dst: FAR });
  assert.deepEqual(events.find(({ event }) => event === 'close'), { event: 'close', src: SYSTEM, dst: FAR, sent: 5, received: 8 });

  wire.close();
  await once(run, 'done');

  assert.deepEqual(events.at(-1), { event: 'done', connections: 1, refused: 0, datagrams: 0 });
  assert.equal(device.closed, true);
  await until(() => run.state === 'ended');

  socks.close();
});

test('tun2socks: what the proxy cannot reach is refused, with the reason of the proxy', async () => {
  const socks = await proxy({ unreachable: [FAR.port] });
  const device = systemDevice();
  const { run, events } = scriptOver(device, { proxy: `socks5://${socks.address}` });
  const system = new System(device);

  await system.open();
  await untilAsync(async () => {
    await system.take();
    return system.wasReset;
  });

  assert.deepEqual(events.find(({ event }) => event === 'refused'), { event: 'refused', src: SYSTEM, dst: FAR, reason: 'connection refused' });

  await run.stop();
  socks.close();
});

test('tun2socks: logs in with the username and the password of the proxy address', async () => {
  const socks = await proxy({ credentials: 'alice:s3cret' });
  const device = systemDevice();
  const { run } = scriptOver(device, { proxy: `socks5://alice:s3cret@${socks.address}` });
  const system = new System(device);

  await system.open();
  await offerOf(system);
  assert.deepEqual(socks.seen.logins, ['alice:s3cret']);
  await run.stop();

  const strangerDevice = systemDevice();
  const { run: strangerRun, events } = scriptOver(strangerDevice, { proxy: `socks5://alice:wrong@${socks.address}` });
  const stranger = new System(strangerDevice);

  await stranger.open();
  await until(() => events.some(({ event }) => event === 'refused'));
  assert.equal(events.find(({ event }) => event === 'refused').reason, 'the proxy rejected the username and the password');

  await strangerRun.stop();
  socks.close();
});

test('tun2socks: datagrams go through a UDP association and the answers come back from where they were sent to', async () => {
  const socks = await proxy();
  const device = systemDevice();
  const { run } = scriptOver(device, { proxy: socks.address });
  const question = new Packet({ iface: IPV4 }).ipv4({ src: SYSTEM.ip, dst: '8.8.8.8' }).udp({ src: 5353, dst: 53 }).payload({ data: Buffer.from('question') });

  await until(() => device.onPacket !== null);
  device.onPacket(question.buffer);
  await until(() => device.written.length === 1);

  const answer = new Packet({ buffer: device.written[0], iface: IPV4 });

  assert.deepEqual(socks.seen.datagrams, [{ ip: '8.8.8.8', port: 53, data: 'question' }]);
  assert.equal(answer.layers.IPv4.src, '8.8.8.8');
  assert.equal(answer.layers.IPv4.dst, SYSTEM.ip);
  assert.equal(answer.layers.UDP.src, 53);
  assert.equal(answer.layers.UDP.dst, 5353);
  assert.equal(String(answer.buffer.subarray(28)), 're:question');

  await run.stop();
  assert.equal(run.state, 'stopped');
  assert.equal(device.closed, true);

  socks.close();
});

test('tun2socks: declares its arguments, needs a SOCKS5 proxy and does not run on Windows', async () => {
  assert.equal(usageOf(catalogue.tun2socks), '<proxy> [--address 198.18.0.1/15] [--name ...] [--mtu 1500] [--idle 60000]');
  assert.match(unsupportedReason('tun2socks', catalogue.tun2socks.options, { speaks: ['ipv4'], system: { platform: 'win32' } }), /tun2socks supports linux, mac, this system is win32/);

  const device = systemDevice();
  const { run } = scriptOver(device, { proxy: 'http://127.0.0.1:8080' });

  await assert.rejects(once(run, 'done'), /tun2socks needs a SOCKS5 proxy, http:\/\/127\.0\.0\.1:8080 is not one/);
  assert.equal(device.closed, true);
});
