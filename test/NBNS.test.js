import { strict as assert } from 'node:assert';
import test from 'node:test';

import otw, { Packet, FilterBuilder, nbns, udp } from '#lib/index';
import { NBNS } from '#lib/layers/NBNS';

const ETHERNET = { linktype: 1 };
const DESKTOP = { ip: '192.168.1.30', mac: 'aa:bb:cc:00:11:22' };
const ASKER = { ip: '192.168.1.20' };
const ANY_NAME_ON_THE_WIRE = `CK${'A'.repeat(30)}`;
const FRED_ON_THE_WIRE = 'EGFCEFEECACACACACACACACACACACACA';

const hexOf = (text) => {
  return Buffer.from(text, 'latin1').toString('hex');
};

const answered = (describe) => {
  const description = new Packet({ iface: ETHERNET })
    .ethernet()
    .ipv4({ src: DESKTOP.ip, dst: ASKER.ip })
    .udp({ src: nbns.PORT, dst: 50000 });

  return new Packet({ buffer: describe(description).buffer, iface: ETHERNET });
};

const statusOnTheWire = () => {
  const header = '123484000000000100000000';
  const name = `20${hexOf(ANY_NAME_ON_THE_WIRE)}00`;
  const tail = '00210001000000000065';
  const workstation = `${hexOf('DESKTOP-1'.padEnd(15))}000400`;
  const workgroup = `${hexOf('WORKGROUP'.padEnd(15))}008400`;
  const fileServer = `${hexOf('DESKTOP-1'.padEnd(15))}200400`;
  const statistics = `${DESKTOP.mac.replaceAll(':', '')}${'00'.repeat(40)}`;

  return Buffer.from(`${header}${name}${tail}03${workstation}${workgroup}${fileServer}${statistics}`, 'hex');
};

const STATUS = {
  names: [
    { name: 'DESKTOP-1', suffix: nbns.SUFFIX_WORKSTATION, group: false, active: true },
    { name: 'WORKGROUP', suffix: nbns.SUFFIX_WORKSTATION, group: true, active: true },
    { name: 'DESKTOP-1', suffix: nbns.SUFFIX_FILE_SERVER, group: false, active: true },
  ],
  hardwareAddress: DESKTOP.mac,
};

test('port 137 under UDP is NBNS, and a node status query is the one every scanner sends', () => {
  const built = new Packet({ iface: ETHERNET })
    .ethernet()
    .ipv4({ src: ASKER.ip, dst: DESKTOP.ip })
    .udp({ src: 50000 })
    .nbns({ id: 0x1234, questions: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT }] });

  const parsed = new Packet({ buffer: built.buffer, iface: ETHERNET });
  const query = parsed.layers.NBNS;

  assert.deepEqual(Object.keys(parsed.layers), ['Ethernet', 'IPv4', 'UDP', 'NBNS']);
  assert.equal(parsed.layers.UDP.dst, nbns.PORT);
  assert.equal(udp.PORT_NBNS, nbns.PORT);
  assert.equal(query.buffer.toString('hex'), `12340000000100000000000020${hexOf(ANY_NAME_ON_THE_WIRE)}0000210001`);
  assert.deepEqual(query.questions, [{ name: '*', suffix: 0, type: nbns.TYPE_NBSTAT, class: nbns.CLASS_IN }]);
  assert.equal(query.error, null);
});

test('a name is written as the 32 letters of the RFC and read back with its suffix', () => {
  const query = new NBNS({ broadcast: 1, rd: 1, questions: [{ name: 'fred', suffix: 0x20 }] });
  const [question] = new NBNS(query.buffer).questions;

  assert.ok(query.buffer.includes(Buffer.from(FRED_ON_THE_WIRE)));
  assert.equal(query.buffer.readUInt16BE(2), 0x0110);
  assert.deepEqual(question, { name: 'FRED', suffix: 0x20, type: nbns.TYPE_NB, class: nbns.CLASS_IN });
  assert.throws(() => new NBNS({ questions: [{ name: 'A-NAME-OF-SIXTEEN' }] }), /longer than 15 bytes/);
});

test('a node status response assembled by hand is read: the names, what each is for, and the hardware address', () => {
  const response = new NBNS(statusOnTheWire());
  const [record] = response.answers;

  assert.equal(response.qr, nbns.RESPONSE);
  assert.equal(response.aa, 1);
  assert.equal(response.error, null);
  assert.deepEqual(record, { name: '*', suffix: 0, type: nbns.TYPE_NBSTAT, class: nbns.CLASS_IN, ttl: 0, rdata: STATUS });
});

test('a node status response is written the way it is read', () => {
  const written = new NBNS({ id: 0x1234, qr: 1, aa: 1, answers: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT, rdata: STATUS }] });

  assert.deepEqual(written.buffer, statusOnTheWire());

  const samba = new NBNS({ qr: 1, answers: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT, rdata: { names: [{ name: 'NAS', suffix: 0 }] } }] });

  assert.deepEqual(new NBNS(samba.buffer).answers[0].rdata, {
    names: [{ name: 'NAS', suffix: 0, group: false, active: true }],
    hardwareAddress: '00:00:00:00:00:00',
  });
});

test('an answer to a name query carries the addresses of the name', () => {
  const response = answered(description => description.nbns({
    qr: 1,
    answers: [{ name: 'DESKTOP-1', suffix: nbns.SUFFIX_FILE_SERVER, type: nbns.TYPE_NB, ttl: 300, rdata: [{ address: DESKTOP.ip }, { address: '10.0.0.5', group: true, nodeType: 3 }] }],
  })).layers.NBNS;

  assert.deepEqual(response.answers, [{
    name: 'DESKTOP-1',
    suffix: nbns.SUFFIX_FILE_SERVER,
    type: nbns.TYPE_NB,
    class: nbns.CLASS_IN,
    ttl: 300,
    rdata: [
      { address: DESKTOP.ip, group: false, nodeType: 0 },
      { address: '10.0.0.5', group: true, nodeType: 3 },
    ],
  }]);

  assert.deepEqual(response.toObject().answers, response.answers);
});

test('a message cut short, or one that is not NetBIOS, keeps what was read and says so', () => {
  const whole = statusOnTheWire();
  const cut = new NBNS(whole.subarray(0, whole.length - 60));
  const notNetbios = new NBNS(Buffer.from(`00000000000100000000000003${hexOf('www')}0000010001`, 'hex'));

  assert.equal(cut.error, 'NBNS_BAD_MESSAGE');
  assert.deepEqual(cut.answers, []);
  assert.equal(cut.toObject().error, 'NBNS_BAD_MESSAGE');
  assert.equal(notNetbios.error, 'NBNS_BAD_MESSAGE');
});

test('a filter matches on the header of the message, and an awaited query gets a random identifier', async () => {
  const response = answered(description => description.nbns({ qr: 1, answers: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT, rdata: STATUS }] }));
  const query = answered(description => description.nbns({ questions: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT }] }));
  const responses = new FilterBuilder().udp({ port: nbns.PORT }).nbns({ qr: 1 });

  assert.equal(responses.test(response), true);
  assert.equal(responses.test(query), false);

  const system = {
    platform: 'darwin',
    async getRoutingTable() {
      return { en0: [{ destination: 'default', gateway: '192.168.1.1', prefixLength: 0, family: 'AF_INET', flags: ['U', 'G'], metric: 0 }] };
    },
    networkInterfaces() {
      return { en0: [{ address: ASKER.ip, family: 'IPv4', mac: '5c:e9:1e:9d:fc:40', internal: false }] };
    },
  };

  const awaited = await otw({ system }).packet().ethernet({ dst: DESKTOP.mac }).ipv4({ dst: DESKTOP.ip }).udp().nbns({ questions: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT }] });
  const again = await otw({ system }).packet().ethernet({ dst: DESKTOP.mac }).ipv4({ dst: DESKTOP.ip }).udp().nbns({ questions: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT }] });

  assert.equal(awaited.layers.UDP.dst, nbns.PORT);
  assert.ok(awaited.layers.UDP.src >= 49152);
  assert.ok(awaited.layers.NBNS.id !== 0 || again.layers.NBNS.id !== 0);
});
