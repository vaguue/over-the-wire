import { strict as assert } from 'node:assert';
import test from 'node:test';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import otw, { Packet, tls, http } from '#lib/index';
import { TLS } from '#lib/layers/TLS';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
const KEY = fs.readFileSync(path.join(DATA, 'tls-test-key.pem'));
const CERTIFICATE = fs.readFileSync(path.join(DATA, 'tls-test-cert.pem'));

const ETHERNET = { linktype: 1 };
const CLIENT = { ip: '10.0.0.1', port: 40000 };
const SERVER = { ip: '10.0.0.2', port: tls.PORT };

const segmentBetween = (from, to, describe, seq = 1) => {
  const description = new Packet({ iface: ETHERNET })
    .ethernet()
    .ipv4({ src: from.ip, dst: to.ip })
    .tcp({ src: from.port, dst: to.port, seq, flags: { psh: 1, ack: 1 } });

  return new Packet({ buffer: describe(description).buffer, iface: ETHERNET });
};

const pairOfSessions = (clientOptions = {}, serverOptions = {}) => {
  const client = tls.session({ serverName: 'localhost', ca: CERTIFICATE, ...clientOptions });
  const server = tls.session({ isServer: true, key: KEY, cert: CERTIFICATE, ...serverOptions });
  const flights = { fromClient: [], fromServer: [] };
  const plaintext = { atClient: [], atServer: [] };

  const toServer = (records) => {
    flights.fromClient.push(records);
    plaintext.atServer.push(server.receive(records));
  };

  const toClient = (records) => {
    flights.fromServer.push(records);
    plaintext.atClient.push(client.receive(records));
  };

  client.on('records', toServer);
  server.on('records', toClient);

  return { client, server, flights, plaintext, toServer, toClient };
};

test('a record is built and read back', () => {
  const parsed = segmentBetween(CLIENT, SERVER, description => description.tls({ fragment: Buffer.from('sealed') }));

  assert.deepEqual(Object.keys(parsed.layers), ['Ethernet', 'IPv4', 'TCP', 'TLS']);

  const record = parsed.layers.TLS;

  assert.equal(record.buffer.toString('hex'), `1703030006${Buffer.from('sealed').toString('hex')}`);
  assert.equal(record.type, tls.TYPE_APPLICATION_DATA);
  assert.equal(record.version, tls.VERSION_TLS_1_2);
  assert.equal(record.fragmentLength, 6);
  assert.equal(record.fragment.toString(), 'sealed');
  assert.equal(record.startsRecord, true);
  assert.equal(record.error, null);

  assert.deepEqual(record.records, [{
    type: tls.TYPE_APPLICATION_DATA,
    version: tls.VERSION_TLS_1_2,
    length: 6,
    fragment: Buffer.from('sealed'),
    handshake: [],
    alert: null,
  }]);
});

test('an alert is described and read', () => {
  const parsed = segmentBetween(SERVER, CLIENT, description => description.tls({
    type: tls.TYPE_ALERT,
    fragment: Buffer.from([tls.ALERT_FATAL, tls.ALERT_HANDSHAKE_FAILURE]),
  }));

  assert.deepEqual(parsed.layers.TLS.records[0].alert, { level: tls.ALERT_FATAL, description: tls.ALERT_HANDSHAKE_FAILURE });
});

test('bytes that do not start a record are not TLS', () => {
  assert.equal(TLS.recognises(Buffer.from('GET / HTTP/1.1\r\n\r\n')), false);
  assert.equal(TLS.recognises(Buffer.from([tls.TYPE_HANDSHAKE, 3, 3, 0])), false);
  assert.equal(TLS.recognises(Buffer.from([tls.TYPE_HANDSHAKE, 2, 0, 0, 1, 0])), false);
  assert.equal(TLS.recognises(Buffer.from([tls.TYPE_HANDSHAKE, 3, 1, 0, 1, 0])), true);

  const parsed = segmentBetween(CLIENT, SERVER, description => description.payload({ data: Buffer.from('plain text') }));

  assert.equal(parsed.layers.TLS, undefined);
});

test('the hello messages of a handshake are read from the wire', async () => {
  const { client, server, flights } = pairOfSessions({ alpn: ['h2', 'http/1.1'] }, { alpn: ['http/1.1'] });

  await client.handshake();

  const [clientHello] = segmentBetween(CLIENT, SERVER, description => description.payload({ data: flights.fromClient[0] })).layers.TLS.records;
  const [hello] = clientHello.handshake;

  assert.equal(clientHello.type, tls.TYPE_HANDSHAKE);
  assert.equal(hello.type, tls.HANDSHAKE_CLIENT_HELLO);
  assert.equal(hello.serverName, 'localhost');
  assert.deepEqual(hello.alpn, ['h2', 'http/1.1']);
  assert.equal(hello.version, tls.VERSION_TLS_1_3);
  assert.ok(hello.versions.includes(tls.VERSION_TLS_1_2));
  assert.equal(hello.random.length, 32);
  assert.ok(hello.cipherSuites.length > 0);
  assert.ok(hello.extensions.some(({ type }) => type === tls.EXTENSION_SERVER_NAME));

  const answer = segmentBetween(SERVER, CLIENT, description => description.payload({ data: flights.fromServer[0] })).layers.TLS.records;
  const [serverHello] = answer[0].handshake;

  assert.equal(serverHello.type, tls.HANDSHAKE_SERVER_HELLO);
  assert.equal(serverHello.version, tls.VERSION_TLS_1_3);
  assert.ok(hello.cipherSuites.includes(serverHello.cipherSuite));
  assert.ok(answer.some(({ type }) => type === tls.TYPE_APPLICATION_DATA));
  assert.ok(answer.filter(({ type }) => type === tls.TYPE_APPLICATION_DATA).every(({ handshake }) => handshake.length === 0));

  client.close();
  server.close();
});

test('a session reads a record that takes several segments', async () => {
  const { client, server, flights } = pairOfSessions();

  await client.handshake();
  client.close();
  server.close();

  const [flight] = flights.fromServer;
  const reading = tls.session();
  const cut = [0, 700, 1300, flight.length];
  const perSegment = [];
  let sequence = 1;

  for (let piece = 1; piece < cut.length; piece++) {
    const bytes = flight.subarray(cut[piece - 1], cut[piece]);
    const packet = segmentBetween(SERVER, CLIENT, description => description.payload({ data: bytes }), sequence);

    sequence += bytes.length;
    perSegment.push({ records: reading.read(packet), layer: packet.layers.TLS });
  }

  const alone = segmentBetween(SERVER, CLIENT, description => description.payload({ data: flight })).layers.TLS.records;

  assert.equal(perSegment[0].layer.startsRecord, true);
  assert.deepEqual(perSegment[0].records, []);
  assert.equal(perSegment[1].layer.startsRecord, false);
  assert.equal(perSegment[1].records[0].handshake[0].type, tls.HANDSHAKE_SERVER_HELLO);
  assert.deepEqual(perSegment.flatMap(({ records }) => records), alone);
  assert.equal(reading.state.size, 1);

  reading.close();
  assert.equal(reading.state.size, 0);
});

test('two sessions carry an HTTP exchange: TLS under HTTP on both sides', async () => {
  const wire = otw();
  const { client, server, plaintext } = pairOfSessions({ alpn: ['http/1.1'] }, { alpn: ['http/1.1'] });
  const web = { client: http.session(), server: http.session() };

  const details = await client.handshake();

  assert.equal(details.version, 'TLSv1.3');
  assert.equal(details.alpn, 'http/1.1');
  assert.equal(details.serverName, 'localhost');
  assert.equal(details.authorized, true);
  assert.equal(details.peerCertificate.subject, 'CN=localhost');
  assert.equal(client.secure, true);
  assert.equal(Buffer.concat([...plaintext.atClient, ...plaintext.atServer]).length, 0);

  const request = wire.packet().http({ method: http.METHOD_POST, path: '/over-tls', headers: { Host: 'localhost' }, body: 'sealed' }).buffer;
  const sealedRequest = await client.protect(request);

  web.client.request(request);

  assert.ok(sealedRequest.length > request.length);
  assert.equal(TLS.recognises(sealedRequest), true);
  assert.equal(sealedRequest.includes('over-tls'), false);

  const [received] = web.server.request(server.receive(sealedRequest));

  assert.equal(received.path, '/over-tls');

  const answer = wire.packet().http({ status: http.STATUS_OK, body: `${received.method} ${received.path} ${received.body}` }).buffer;
  const [response] = web.client.response(client.receive(await server.protect(answer)));

  assert.equal(response.status, http.STATUS_OK);
  assert.equal(response.body.toString(), 'POST /over-tls sealed');

  const serverEnded = once(server, 'end');
  const clientEnded = once(client, 'end');
  const closeNotify = await client.end();

  assert.ok(closeNotify.length > 0);
  assert.equal(server.receive(closeNotify).length, 0);
  await Promise.all([serverEnded, clientEnded]);

  assert.equal(server.ended, true);
  assert.equal(client.ended, true);

  client.close();
  server.close();
  web.client.close();
  web.server.close();
  wire.close();
});

test('plaintext in pieces and records in pieces come out whole', async () => {
  const { client, server } = pairOfSessions();

  await client.handshake();

  const sealed = Buffer.concat(await Promise.all([client.protect(Buffer.from('one ')), client.protect(Buffer.from('two'))]));
  const middle = sealed.length - 5;

  assert.equal(server.receive(sealed.subarray(0, middle)).toString(), 'one ');
  assert.equal(server.receive(sealed.subarray(middle)).toString(), 'two');

  client.close();
  server.close();
});

test('plaintext given before the handshake is over is protected once the keys are there', async () => {
  const { client, server, plaintext } = pairOfSessions();
  const early = client.protect(Buffer.from('early'));

  await client.handshake();

  const said = Buffer.concat([...plaintext.atServer, server.receive(await early)]);

  assert.equal(said.toString(), 'early');

  client.close();
  server.close();
});

test('TLS 1.2 is spoken when nothing newer is allowed', async () => {
  const { client, server } = pairOfSessions({ maxVersion: 'TLSv1.2' });

  const details = await client.handshake();

  assert.equal(details.version, 'TLSv1.2');

  client.close();
  server.close();
});

test('a certificate nobody vouches for stops the session', async () => {
  const { client, server } = pairOfSessions({ ca: [] });

  await assert.rejects(client.handshake(), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });

  assert.equal(client.error, 'DEPTH_ZERO_SELF_SIGNED_CERT');
  assert.equal(client.secure, false);
  await assert.rejects(client.handshake(), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });

  client.close();
  server.close();
});

test('a closed session takes nothing and refuses a handshake', async () => {
  const { client, server } = pairOfSessions();
  const pending = client.handshake();

  client.close();

  await assert.rejects(pending, { code: 'ERR_TLS_SESSION_CLOSED' });
  await assert.rejects(client.handshake(), { code: 'ERR_TLS_SESSION_CLOSED' });

  assert.equal((await client.protect(Buffer.from('ignored'))).length, 0);
  assert.equal(client.receive(Buffer.from('ignored')).length, 0);
  assert.equal((await client.end()).length, 0);
  client.close();
  server.close();
});
