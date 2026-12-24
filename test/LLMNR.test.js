import { strict as assert } from 'node:assert';
import test from 'node:test';

import { Packet, FilterBuilder, llmnr, udp } from '#lib/index';
import { LLMNR } from '#lib/layers/LLMNR';

const ETHERNET = { linktype: 1 };
const DESKTOP = { ip: '192.168.1.30', name: 'desktop-1' };
const ASKER = { ip: '192.168.1.20' };
const REVERSE_NAME = '30.1.168.192.in-addr.arpa';

const hexOf = (text) => {
  return Buffer.from(text, 'utf8').toString('hex');
};

const asked = (questions) => {
  const built = new Packet({ iface: ETHERNET })
    .ethernet()
    .ipv4({ src: ASKER.ip, dst: llmnr.ADDRESS_IPV4 })
    .udp({ src: 50000 })
    .llmnr({ questions });

  return new Packet({ buffer: built.buffer, iface: ETHERNET });
};

const answered = (message) => {
  const built = new Packet({ iface: ETHERNET })
    .ethernet()
    .ipv4({ src: DESKTOP.ip, dst: ASKER.ip })
    .udp({ src: llmnr.PORT, dst: 50000 })
    .llmnr({ qr: 1, ...message });

  return new Packet({ buffer: built.buffer, iface: ETHERNET });
};

test('port 5355 under UDP is LLMNR, in a query and in the answer that comes back from it', () => {
  const query = asked([{ name: DESKTOP.name }]);
  const response = answered({ questions: [{ name: DESKTOP.name }], answers: [{ name: DESKTOP.name, type: llmnr.TYPE_A, rdata: DESKTOP.ip }] });

  assert.deepEqual(Object.keys(query.layers), ['Ethernet', 'IPv4', 'UDP', 'LLMNR']);
  assert.deepEqual(Object.keys(response.layers), ['Ethernet', 'IPv4', 'UDP', 'LLMNR']);
  assert.equal(query.layers.UDP.dst, llmnr.PORT);
  assert.equal(udp.PORT_LLMNR, llmnr.PORT);
  assert.deepEqual(query.layers.LLMNR.questions, [{ name: DESKTOP.name, type: llmnr.TYPE_A, class: llmnr.CLASS_IN }]);
});

test('an answer is read record by record: the address of a name and the name of an address', () => {
  const response = answered({
    questions: [{ name: REVERSE_NAME, type: llmnr.TYPE_PTR }],
    answers: [
      { name: REVERSE_NAME, type: llmnr.TYPE_PTR, rdata: DESKTOP.name },
      { name: DESKTOP.name, type: llmnr.TYPE_A, ttl: 60, rdata: DESKTOP.ip },
      { name: DESKTOP.name, type: llmnr.TYPE_AAAA, rdata: 'fe80::1' },
    ],
  }).layers.LLMNR;

  assert.equal(response.qr, llmnr.RESPONSE);
  assert.equal(response.qdCount, 1);
  assert.equal(response.anCount, 3);
  assert.equal(response.error, null);

  assert.deepEqual(response.answers, [
    { name: REVERSE_NAME, type: llmnr.TYPE_PTR, class: llmnr.CLASS_IN, ttl: llmnr.TTL_OF_ANSWERS, rdata: DESKTOP.name },
    { name: DESKTOP.name, type: llmnr.TYPE_A, class: llmnr.CLASS_IN, ttl: 60, rdata: DESKTOP.ip },
    { name: DESKTOP.name, type: llmnr.TYPE_AAAA, class: llmnr.CLASS_IN, ttl: llmnr.TTL_OF_ANSWERS, rdata: 'fe80::1' },
  ]);

  assert.deepEqual(response.toObject().answers, response.answers);
});

test('an answer assembled by hand is read: the flags of LLMNR and a name compressed by the responder', () => {
  const header = 'beef85000001000100000000';
  const question = `09${hexOf(DESKTOP.name)}0000010001`;
  const answer = 'c00c000100010000001e0004c0a8011e';
  const response = new LLMNR(Buffer.from(`${header}${question}${answer}`, 'hex'));

  assert.equal(response.id, 0xbeef);
  assert.equal(response.qr, 1);
  assert.equal(response.c, 1);
  assert.equal(response.t, 1);
  assert.equal(response.tc, 0);
  assert.equal(response.error, null);
  assert.deepEqual(response.answers, [{ name: DESKTOP.name, type: llmnr.TYPE_A, class: llmnr.CLASS_IN, ttl: 30, rdata: DESKTOP.ip }]);
});

test('a name outside ASCII survives the wire, and a message cut short says so', () => {
  const name = 'рабочий-стол';
  const whole = new LLMNR({ qr: 1, questions: [{ name }], answers: [{ name, type: llmnr.TYPE_A, rdata: DESKTOP.ip }] });
  const cut = new LLMNR(whole.buffer.subarray(0, whole.buffer.length - 3));

  assert.equal(new LLMNR(whole.buffer).answers[0].name, name);
  assert.equal(cut.error, 'LLMNR_BAD_MESSAGE');
  assert.equal(cut.questions.length, 1);
  assert.deepEqual(cut.answers, []);
  assert.equal(cut.toObject().error, 'LLMNR_BAD_MESSAGE');
});

test('a filter matches on the header of the message', () => {
  const responses = new FilterBuilder().udp({ port: llmnr.PORT }).llmnr({ qr: 1 });

  assert.equal(responses.test(answered({ answers: [{ name: DESKTOP.name, type: llmnr.TYPE_A, rdata: DESKTOP.ip }] })), true);
  assert.equal(responses.test(asked([{ name: DESKTOP.name }])), false);
});
