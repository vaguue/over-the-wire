import { strict as assert } from 'node:assert';
import test from 'node:test';

import { Packet, FilterBuilder, mdns, udp } from '#lib/index';
import { MDNS } from '#lib/layers/MDNS';
import { DNS } from '#lib/layers/DNS';

const ETHERNET = { linktype: 1 };
const HOST = { ip: '192.168.1.20', name: 'kitchen.local' };
const SERVICE = '_airplay._tcp.local';
const INSTANCE = `Kitchen – Speaker\\.2.${SERVICE}`;

const multicast = (describe) => {
  const description = new Packet({ iface: ETHERNET })
    .ethernet()
    .ipv4({ src: HOST.ip, dst: mdns.ADDRESS_IPV4, ttl: mdns.HOP_LIMIT })
    .udp({ src: mdns.PORT, dst: mdns.PORT });

  return new Packet({ buffer: describe(description).buffer, iface: ETHERNET });
};

const announcement = {
  qr: 1,
  answers: [
    { name: SERVICE, type: mdns.TYPE_PTR, ttl: mdns.TTL_OF_OTHER_RECORDS, rdata: INSTANCE },
  ],
  additional: [
    { name: INSTANCE, type: mdns.TYPE_SRV, cacheFlush: true, rdata: { priority: 0, weight: 0, port: 7000, target: HOST.name } },
    { name: INSTANCE, type: mdns.TYPE_TXT, cacheFlush: true, ttl: mdns.TTL_OF_OTHER_RECORDS, rdata: ['model=Speaker2,1', 'name=Кухня', 'flag'] },
    { name: HOST.name, type: mdns.TYPE_A, cacheFlush: true, rdata: HOST.ip },
    { name: HOST.name, type: mdns.TYPE_AAAA, cacheFlush: true, rdata: 'fe80::1' },
    { name: HOST.name, type: mdns.TYPE_NSEC, cacheFlush: true, rdata: { nextName: HOST.name, types: [mdns.TYPE_A, mdns.TYPE_AAAA] } },
  ],
};

test('port 5353 under UDP is MDNS, port 53 stays DNS', () => {
  const question = { name: mdns.ALL_SERVICES, type: mdns.TYPE_PTR };
  const parsed = multicast(description => description.mdns({ questions: [question] }));

  assert.deepEqual(Object.keys(parsed.layers), ['Ethernet', 'IPv4', 'UDP', 'MDNS']);
  assert.equal(udp.PORT_MDNS, mdns.PORT);

  const unicast = new Packet({ iface: ETHERNET })
    .ethernet()
    .ipv4({ src: HOST.ip, dst: '192.168.1.1' })
    .udp({ src: 40000, dst: udp.PORT_DNS })
    .dns({ questions: [{ name: 'example.com', type: DNS.TYPES.A }] });

  assert.deepEqual(Object.keys(new Packet({ buffer: unicast.buffer, iface: ETHERNET }).layers), ['Ethernet', 'IPv4', 'UDP', 'DNS']);
});

test('a query is built with the defaults of multicast and read back', () => {
  const parsed = multicast(description => description.mdns({
    questions: [
      { name: mdns.ALL_SERVICES, type: mdns.TYPE_PTR, unicastResponse: true },
      { name: HOST.name },
    ],
  }));

  const query = parsed.layers.MDNS;

  assert.equal(query.id, 0);
  assert.equal(query.qr, 0);
  assert.equal(query.aa, 0);
  assert.equal(query.qdCount, 2);
  assert.equal(query.error, null);

  assert.deepEqual(query.questions, [
    { name: mdns.ALL_SERVICES, type: mdns.TYPE_PTR, class: mdns.CLASS_IN, unicastResponse: true },
    { name: HOST.name, type: mdns.TYPE_ANY, class: mdns.CLASS_IN, unicastResponse: false },
  ]);

  const classOfTheFirstQuestion = query.buffer.readUInt16BE(query.buffer.indexOf(Buffer.from([0x00, 0x00, 0x0c])) + 3);

  assert.equal(classOfTheFirstQuestion, 0x8001);
});

test('an announcement of a service is read record by record', () => {
  const response = multicast(description => description.mdns(announcement)).layers.MDNS;

  assert.equal(response.qr, 1);
  assert.equal(response.aa, 1);
  assert.equal(response.anCount, 1);
  assert.equal(response.arCount, 5);
  assert.equal(response.error, null);

  assert.deepEqual(response.answers, [
    { name: SERVICE, type: mdns.TYPE_PTR, class: mdns.CLASS_IN, ttl: 4500, cacheFlush: false, rdata: INSTANCE },
  ]);

  const [service, text, address, addressV6, exists] = response.additional;

  assert.deepEqual(service, {
    name: INSTANCE,
    type: mdns.TYPE_SRV,
    class: mdns.CLASS_IN,
    ttl: mdns.TTL_OF_HOST_RECORDS,
    cacheFlush: true,
    rdata: { priority: 0, weight: 0, port: 7000, target: HOST.name },
  });

  assert.deepEqual(text.rdata, ['model=Speaker2,1', 'name=Кухня', 'flag']);
  assert.equal(address.rdata, HOST.ip);
  assert.equal(addressV6.rdata, 'fe80::1');
  assert.deepEqual(exists.rdata, { nextName: HOST.name, types: [mdns.TYPE_A, mdns.TYPE_AAAA] });
  assert.equal(exists.cacheFlush, true);

  assert.deepEqual(response.toObject().additional, response.additional);
});

test('a name with a dot and letters outside ASCII in a label survives the wire', () => {
  const response = multicast(description => description.mdns(announcement)).layers.MDNS;
  const labelOnTheWire = Buffer.from('Kitchen – Speaker.2', 'utf8');

  assert.ok(response.buffer.includes(Buffer.concat([Buffer.from([labelOnTheWire.length]), labelOnTheWire])));
  assert.equal(response.answers[0].rdata, INSTANCE);
});

test('names compressed by a real responder are read', () => {
  const header = '000084000000000200000000';
  const service = `08${Buffer.from('_airplay').toString('hex')}04${Buffer.from('_tcp').toString('hex')}05${Buffer.from('local').toString('hex')}00`;
  const pointerToService = 'c00c';
  const pointerToInstance = 'c02b';
  const instance = `03${Buffer.from('Den').toString('hex')}${pointerToService}`;
  const pointer = `${service}000c0001000011940006${instance}`;
  const text = `${pointerToInstance}0010800100001194000403${Buffer.from('a=1').toString('hex')}`;
  const message = new MDNS(Buffer.from(`${header}${pointer}${text}`, 'hex'));

  assert.equal(message.error, null);
  assert.equal(message.answers[0].rdata, `Den.${SERVICE}`);

  assert.deepEqual(message.answers[1], {
    name: `Den.${SERVICE}`,
    type: mdns.TYPE_TXT,
    class: mdns.CLASS_IN,
    ttl: 4500,
    cacheFlush: true,
    rdata: ['a=1'],
  });
});

test('a goodbye and an empty TXT are written as the RFC says', () => {
  const response = new MDNS({
    qr: 1,
    answers: [
      { name: SERVICE, type: mdns.TYPE_PTR, ttl: mdns.TTL_GOODBYE, rdata: INSTANCE },
      { name: INSTANCE, type: mdns.TYPE_TXT, rdata: [] },
    ],
  });

  const [goodbye, text] = new MDNS(response.buffer).answers;

  assert.equal(goodbye.ttl, 0);
  assert.deepEqual(text.rdata, []);
  assert.equal(response.buffer.at(-1), 0);
  assert.equal(response.buffer.readUInt16BE(response.buffer.length - 3), 1);
});

test('a message cut short keeps what was read and says so', () => {
  const whole = new MDNS(announcement).buffer;
  const cut = new MDNS(whole.subarray(0, whole.length - 10));

  assert.equal(cut.error, 'MDNS_BAD_MESSAGE');
  assert.equal(cut.answers.length, 1);
  assert.equal(cut.additional.length, 4);
  assert.equal(cut.toObject().error, 'MDNS_BAD_MESSAGE');
});

test('a filter matches on the header of the message', () => {
  const response = multicast(description => description.mdns(announcement));
  const query = multicast(description => description.mdns({ questions: [{ name: SERVICE, type: mdns.TYPE_PTR }] }));
  const responses = new FilterBuilder().udp({ port: mdns.PORT }).mdns({ qr: 1 });

  assert.equal(responses.matches(response), true);
  assert.equal(responses.matches(query), false);
});
