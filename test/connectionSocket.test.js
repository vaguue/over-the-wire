import { strict as assert } from 'node:assert';
import test from 'node:test';
import { once } from 'node:events';

import otw, { ConnectionStream, ConnectionListener, http } from '#lib/index';

const LOOPBACK = '127.0.0.1';
const LOOPBACK_V6 = '::1';
const ANY_PORT = 0;

test('a stream socket listens, connects and carries bytes both ways', async () => {
  const wire = otw();

  try {
    const listener = await wire.socket().inet().stream().tcp().bind({ ip: LOOPBACK, port: ANY_PORT }).listen();

    assert.ok(listener instanceof ConnectionListener);
    assert.equal(listener.local.ip, LOOPBACK);
    assert.deepEqual(listener.unsupported, []);

    const client = await wire.socket().inet().stream().tcp().connect(listener.local);
    const [accepted] = await once(listener, 'data');

    assert.ok(client instanceof ConnectionStream);
    assert.ok(accepted instanceof ConnectionStream);
    assert.deepEqual(client.peer, listener.local);
    assert.deepEqual(accepted.peer, client.local);

    const request = accepted.expect(() => true, { timeout: 2000 });
    client.write(Buffer.from('ping'));

    const received = await request;
    assert.equal(received.buffer.toString(), 'ping');
    assert.deepEqual(received.peer, client.local);

    const reply = client.expect(() => true, { timeout: 2000 });
    accepted.write(wire.packet().http({ status: http.STATUS_OK }));

    assert.match((await reply).buffer.toString(), /^HTTP\/1\.1 200 OK\r\n/);
  }
  finally {
    wire.close();
  }
});

test('the end of one side ends the other, and nothing received before it is lost', async () => {
  const wire = otw();

  try {
    const listener = await wire.socket().stream().bind({ ip: LOOPBACK, port: ANY_PORT }).listen();
    const client = await wire.socket().stream().connect(listener.local);
    const [accepted] = await once(listener, 'data');

    accepted.end(Buffer.from('all of it'));

    const received = [];

    for await (const packet of client) {
      received.push(packet.buffer);
    }

    assert.equal(Buffer.concat(received).toString(), 'all of it');
  }
  finally {
    wire.close();
  }
});

test('a stream socket works over IPv6', async (t) => {
  const wire = otw();

  try {
    const listener = await wire.socket().inet6().stream().bind({ ip: LOOPBACK_V6, port: ANY_PORT }).listen().catch(() => null);

    if (listener === null) {
      t.skip('no IPv6 loopback here');
      return;
    }

    const client = await wire.socket().inet6().stream().connect(listener.local);
    const [accepted] = await once(listener, 'data');
    const request = accepted.expect(() => true, { timeout: 2000 });

    client.write(Buffer.from('six'));
    assert.equal((await request).buffer.toString(), 'six');
  }
  finally {
    wire.close();
  }
});

test('closing the wire closes the listener and every connection it accepted', async () => {
  const wire = otw();
  const listener = await wire.socket().stream().bind({ ip: LOOPBACK, port: ANY_PORT }).listen();
  const client = await wire.socket().stream().connect(listener.local);
  const [accepted] = await once(listener, 'data');

  assert.equal(wire.openSockets.size, 3);

  wire.close();

  assert.ok(listener.destroyed);
  assert.ok(client.destroyed);
  assert.ok(accepted.destroyed);
  await assert.rejects(otw().socket().stream().connect(listener.local), { code: 'ESOCKET' });
});

test('an option the system keeps to itself is reported on the socket, keepAlive is passed on', async () => {
  const asked = [];
  const wire = otw({
    system: {
      openConnection: async (options) => {
        asked.push(options);
        return { unsupported: [], once: () => {} };
      },
    },
  });

  const socket = await wire.socket().stream().keepAlive().timeToLive(3).blocking(false).connect({ ip: LOOPBACK, port: 1 });

  assert.deepEqual(asked, [{ family: 'inet', bind: null, connect: { ip: LOOPBACK, port: 1 }, keepAlive: true }]);
  assert.deepEqual(socket.unsupported.map(({ option }) => option), ['timeToLive', 'blocking']);
});

test('a stream socket that is neither connected nor listening, or not TCP, rejects with a code', async () => {
  const wire = otw();

  await assert.rejects(wire.socket().stream().exec(), { code: 'ESOCKET', message: /connect\(\) it to an address or listen\(\) on one/ });
  await assert.rejects(wire.socket().stream().udp().connect({ ip: LOOPBACK, port: 1 }).exec(), { code: 'ESOCKET', message: /TCP only/ });
  await assert.rejects(wire.socket().stream().connect({ ip: LOOPBACK, port: 1 }).exec(), { code: 'ESOCKET', message: /ECONNREFUSED/ });
});
