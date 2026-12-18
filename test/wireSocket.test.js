import { strict as assert } from 'node:assert';
import test from 'node:test';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

import otw, { Wire, SocketStream, icmp } from '#lib/index';
import socketModule from '#lib/socket';
import { SocketBuilder, ipSockets } from '#lib/socketBuilder';

const LOOPBACK = '127.0.0.1';
const firstPort = 20000 + (process.pid % 20000);

const loopbackInterface = () => {
  const [name] = Object.entries(os.networkInterfaces()).find(([, entries]) => entries.some(({ internal }) => internal));
  return name;
};

const withoutConstants = (...names) => {
  const constants = {};

  for (const [name, value] of Object.entries(socketModule)) {
    if (typeof value == 'number' && !names.includes(name)) {
      constants[name] = value;
    }
  }

  return constants;
};

test('wire.socket() describes a socket and opens it when awaited', async () => {
  const wire = otw();
  const description = wire.socket().inet().dgram().bind({ ip: LOOPBACK, port: firstPort });

  assert.ok(description instanceof SocketBuilder);
  assert.equal(String(description), 'inet dgram');

  const server = await description;
  const client = await wire.s.inet().dgram().to({ ip: LOOPBACK, port: firstPort });

  try {
    assert.ok(server instanceof SocketStream);
    assert.deepEqual(server.unsupported, []);
    assert.throws(() => description.raw(), /already opened/);

    const request = server.expect(() => true, { timeout: 2000 });
    client.write(Buffer.from('ping'));

    const received = await request;
    assert.equal(received.buffer.toString(), 'ping');
    assert.equal(received.peer.ip, LOOPBACK);

    const reply = client.expect(() => true, { timeout: 2000 });
    server.write({ data: Buffer.from('pong'), to: received.peer });

    assert.equal((await reply).buffer.toString(), 'pong');
  }
  finally {
    wire.close();
  }

  assert.ok(server.destroyed);
  assert.ok(client.destroyed);
  assert.equal(wire.openSockets.size, 0);
});

test('the constants live on the wire and only the ones this system has', () => {
  const wire = otw();

  assert.equal(wire.sockets.AF_INET, socketModule.AF_INET);
  assert.equal(wire.sockets.IPPROTO_ICMP, socketModule.IPPROTO_ICMP);
  assert.equal(typeof wire.sockets.SOL_SOCKET, 'number');
  assert.equal(typeof wire.sockets.SO_BROADCAST, 'number');
  assert.ok(Object.isFrozen(wire.sockets));

  const elsewhere = otw({ system: { platform: 'win32', socketConstants: withoutConstants('SO_REUSEPORT', 'AF_INET6') } });

  assert.equal(elsewhere.sockets.SO_REUSEPORT, undefined);
  assert.ok(elsewhere.socketCatalogue.missing.includes('SO_REUSEPORT'));
  assert.equal(elsewhere.socket().supports('reusePort'), false);
  assert.equal(elsewhere.socket().supports('inet6'), false);
  assert.equal(elsewhere.socket().supports('broadcast'), true);
});

test('the wire decides which sockets can be described', () => {
  class NarrowWire extends Wire {
    socketKinds() {
      return {
        ...ipSockets,
        families: { inet: 'AF_INET' },
        protocols: { udp: 'IPPROTO_UDP' },
      };
    }
  }

  const narrow = new NarrowWire().socket();
  const usual = otw().socket();

  assert.equal(typeof narrow.inet, 'function');
  assert.equal(narrow.inet6, undefined);
  assert.equal(narrow.icmp, undefined);
  assert.equal(typeof usual.inet6, 'function');
  assert.equal(typeof usual.icmp, 'function');
});

test('the wire asks the system what it can open, once per kind of socket', () => {
  const asked = [];

  const wire = otw({
    system: {
      probeSocket: ({ domain, type, protocol }) => {
        asked.push({ domain, type, protocol });
        return type === socketModule.SOCK_RAW ? 'Operation not permitted' : null;
      },
    },
  });

  const raw = wire.socket().inet().raw().icmp();

  assert.equal(raw.supports(), false);
  assert.deepEqual(raw.availability(), { available: false, reason: 'Operation not permitted' });
  assert.equal(wire.socket().inet().icmp().supports('raw'), false);
  assert.equal(wire.socket().inet().icmp().supports('dgram'), true);
  assert.equal(wire.socket().inet().dgram().supports('udp'), true);

  assert.deepEqual(asked, [
    { domain: socketModule.AF_INET, type: socketModule.SOCK_RAW, protocol: socketModule.IPPROTO_ICMP },
    { domain: socketModule.AF_INET, type: socketModule.SOCK_DGRAM, protocol: socketModule.IPPROTO_ICMP },
    { domain: socketModule.AF_INET, type: socketModule.SOCK_DGRAM, protocol: socketModule.IPPROTO_UDP },
  ]);

  wire.flush();
  raw.supports();
  assert.equal(asked.length, 4);
});

test('what can be opened is the answer of this system for this process', async () => {
  const wire = otw();
  const support = wire.socketSupport();
  const udp = support.find(({ family, type, protocol }) => family === 'inet' && type === 'dgram' && protocol === 'udp');
  const tcpDatagrams = support.find(({ family, type, protocol }) => family === 'inet' && type === 'dgram' && protocol === 'tcp');
  const rawIcmp = support.find(({ family, type, protocol }) => family === 'inet' && type === 'raw' && protocol === 'icmp');

  assert.deepEqual(udp, { family: 'inet', type: 'dgram', protocol: 'udp', available: true, reason: null });
  assert.equal(tcpDatagrams.available, false);
  assert.ok(tcpDatagrams.reason.length > 0);
  assert.equal(wire.socket().inet().dgram().supports('tcp'), false);

  const opened = await wire.socket().inet().raw().icmp().then(() => true, () => false);

  assert.equal(rawIcmp.available, opened);
  wire.close();
});

test('an option this system does not have is reported on the socket instead of thrown', async () => {
  const wire = otw({ system: { platform: 'win32', socketConstants: withoutConstants('SO_REUSEPORT') } });
  const socket = await wire.socket().inet().dgram().reusePort().broadcast();

  try {
    assert.deepEqual(socket.unsupported, [
      { option: 'reusePort', reason: 'SO_REUSEPORT is not defined on win32' },
    ]);
  }
  finally {
    wire.close();
  }
});

test('an option the system refuses is reported the same way and the socket still works', async () => {
  const wire = otw();
  const NO_SUCH_OPTION = 0x7ffe;
  const port = firstPort + 1;

  const socket = await wire.socket()
    .inet()
    .dgram()
    .option(wire.sockets.SOL_SOCKET, NO_SUCH_OPTION, 1)
    .ipv6Only()
    .reuseAddress()
    .bind({ ip: LOOPBACK, port });

  try {
    assert.deepEqual(socket.unsupported.map(({ option }) => option), [`${wire.sockets.SOL_SOCKET}/${NO_SUCH_OPTION}`, 'ipv6Only']);
    assert.ok(socket.unsupported.every(({ reason }) => reason.length > 0));
    assert.equal(socket.socket.getsockopt(wire.sockets.SOL_SOCKET, wire.sockets.SO_REUSEADDR) !== 0, true);

    const echoed = socket.expect(() => true, { timeout: 2000 });
    socket.write({ data: Buffer.from('still works'), to: { ip: LOOPBACK, port } });

    assert.equal((await echoed).buffer.toString(), 'still works');
  }
  finally {
    wire.close();
  }
});

test('a socket that cannot exist rejects with a code', async () => {
  const withoutIpv6 = otw({ system: { platform: 'plan9', socketConstants: withoutConstants('AF_INET6') } });

  await assert.rejects(withoutIpv6.socket().inet6().dgram().exec(), {
    code: 'ENOTSUPPORTED',
    message: 'inet6 sockets are not available on plan9: AF_INET6 is not defined',
  });

  const refusedBySystem = otw({
    system: {
      openSocket: () => {
        throw new Error('Operation not permitted');
      },
    },
  });

  await assert.rejects(refusedBySystem.socket().inet().raw().icmp().exec(), {
    code: 'ESOCKET',
    message: 'Could not open a inet raw icmp socket: Operation not permitted',
  });
});

test('raw sockets open for a privileged user and reject otherwise', async () => {
  const wire = otw();

  try {
    const socket = await wire.socket().inet().raw().icmp().headerIncluded(false);
    assert.equal(socket.iface.linktype, otw.LinkLayerType.LINKTYPE_IPV4);
  }
  catch (err) {
    assert.equal(err.code, 'ESOCKET');
  }
  finally {
    wire.close();
  }
});

test('descriptor flags are set through fcntl, blocking is one of them', async (t) => {
  const wire = otw();
  const port = firstPort + 2;
  const { F_GETFL, F_GETFD, O_NONBLOCK, FD_CLOEXEC } = wire.sockets;
  const receiver = await wire.socket().inet().dgram().bind({ ip: LOOPBACK, port });
  const sender = await wire.socket().inet().dgram().blocking().closeOnExec().to({ ip: LOOPBACK, port });

  try {
    if (process.platform === 'win32') {
      assert.deepEqual(sender.unsupported.map(({ option }) => option), ['blocking', 'closeOnExec']);
      t.skip('descriptor flags are not available on Windows');
      return;
    }

    assert.deepEqual(sender.unsupported, []);
    assert.equal(sender.socket.fcntl(F_GETFL) & O_NONBLOCK, 0);
    assert.equal(sender.socket.fcntl(F_GETFD) & FD_CLOEXEC, FD_CLOEXEC);
    assert.equal(receiver.socket.fcntl(F_GETFL) & O_NONBLOCK, O_NONBLOCK);

    const received = [];
    const everythingArrived = new Promise((resolve) => {
      receiver.on('data', (packet) => {
        received.push(packet.buffer.toString());

        if (received.length === 3) {
          resolve();
        }
      });
    });

    const sentBeforeReturning = [];
    const writeToSystem = sender.socket.write.bind(sender.socket);

    sender.socket.write = (batch) => {
      const everythingWasSent = writeToSystem(batch);
      sentBeforeReturning.push(everythingWasSent);
      return everythingWasSent;
    };

    sender.write(Buffer.from('one'));
    sender.write(Buffer.from('two'));
    sender.write(Buffer.from('three'));

    assert.deepEqual(sentBeforeReturning, [true, true, true]);

    await everythingArrived;
    assert.deepEqual(received.sort(), ['one', 'three', 'two']);
  }
  finally {
    wire.close();
  }
});

test('a descriptor flag can be switched off, and one the system lacks is reported', async () => {
  const wire = otw();
  const socket = await wire.socket().inet().dgram().blocking(false).closeOnExec(false);

  try {
    if (process.platform !== 'win32') {
      assert.deepEqual(socket.unsupported, []);
      assert.equal(socket.socket.fcntl(wire.sockets.F_GETFL) & wire.sockets.O_NONBLOCK, wire.sockets.O_NONBLOCK);
      assert.equal(socket.socket.fcntl(wire.sockets.F_GETFD) & wire.sockets.FD_CLOEXEC, 0);
    }
  }
  finally {
    wire.close();
  }

  const elsewhere = otw({ system: { platform: 'win32', socketConstants: withoutConstants('O_NONBLOCK') } });
  const withoutTheFlag = await elsewhere.socket().inet().dgram().blocking();

  try {
    assert.equal(elsewhere.socket().supports('blocking'), false);
    assert.deepEqual(withoutTheFlag.unsupported, [
      { option: 'blocking', reason: 'O_NONBLOCK is not defined on win32' },
    ]);
  }
  finally {
    elsewhere.close();
  }
});

test('an option with a different spelling per system uses the one this system has', async () => {
  const wire = otw();
  const socket = await wire.socket().inet().dgram().dontFragment();

  try {
    assert.deepEqual(socket.unsupported, []);

    if (wire.sockets.IP_MTU_DISCOVER !== undefined) {
      assert.equal(socket.socket.getsockopt(wire.sockets.IPPROTO_IP, wire.sockets.IP_MTU_DISCOVER), wire.sockets.IP_PMTUDISC_PROBE);
    }
    else {
      assert.notEqual(socket.socket.getsockopt(wire.sockets.IPPROTO_IP, wire.sockets.IP_DONTFRAG), 0);
    }
  }
  finally {
    wire.close();
  }
});

test('a wire bound to an interface binds its sockets to it when the system allows', async () => {
  const iface = loopbackInterface();
  const wire = otw({ iface });
  const socket = await wire.socket().inet().dgram();

  try {
    const refused = socket.unsupported.find(({ option }) => option === 'iface');

    if (refused === undefined) {
      assert.equal(socket.boundToInterface, iface);
    }
    else {
      assert.ok(refused.reason.length > 0);
      assert.equal(socket.boundToInterface, undefined);
    }
  }
  finally {
    wire.close();
  }
});

test('an ICMP datagram socket gets the echo reply', async (t) => {
  const wire = otw();
  let socket;

  try {
    socket = await wire.socket().inet().dgram().icmp().to({ ip: LOOPBACK });
  }
  catch (err) {
    assert.equal(err.code, 'ESOCKET');
    t.skip(`ICMP datagram sockets are not allowed here: ${err.message}`);
    return;
  }

  try {
    const IPV4_HEADER_LENGTH = 20;
    const sequence = 7;

    const isOurReply = ({ buffer }) => {
      const message = buffer[0] >> 4 === 4 ? buffer.subarray(IPV4_HEADER_LENGTH) : buffer;
      return message[0] === icmp.ECHO_REPLY && message.readUInt16BE(6) === sequence;
    };

    const answered = socket.expect(isOurReply, { timeout: 2000 });
    socket.write(wire.packet().icmp({ type: icmp.ECHO_REQUEST, id: process.pid & 0xffff, sequence }));

    assert.notEqual(await answered, null);
  }
  finally {
    wire.close();
  }
});

test('a listener that throws is an uncaught exception, not an abort of the process', () => {
  const script = `
    import otw from '#lib/index';

    const wire = otw();
    const port = ${firstPort + 3};
    const socket = await wire.socket().inet().dgram().bind({ ip: '${LOOPBACK}', port });

    process.on('uncaughtException', (err) => {
      console.log('caught: ' + err.message);
      wire.close();
    });

    socket.on('data', () => {
      throw new Error('listener failed');
    });

    socket.write({ data: Buffer.from('x'), to: { ip: '${LOOPBACK}', port } });
  `;

  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10000 });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'caught: listener failed');
});

test('a socket stream works in the shell, where node:repl makes every emitter look for a domain', () => {
  const script = `
    import 'node:repl';
    import { SocketStream, socket } from '#lib/index';

    const stream = new SocketStream({ domain: socket.AF_INET, type: socket.SOCK_DGRAM });

    stream.once('close', () => {
      console.log('closed');
    });

    stream.destroy();
  `;

  const { stdout, stderr, status } = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });

  assert.equal(stderr, '');
  assert.equal(stdout.trim(), 'closed');
  assert.equal(status, 0);
});
