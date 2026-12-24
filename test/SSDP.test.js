import { strict as assert } from 'node:assert';
import test from 'node:test';

import { Packet, FilterBuilder, ssdp, udp } from '#lib/index';
import { SSDP } from '#lib/layers/SSDP';

const ETHERNET = { linktype: 1 };
const TV = { ip: '192.168.1.226' };
const ASKER = { ip: '192.168.1.20' };
const RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1';

const ANSWER_OF_A_DEVICE = [
  'HTTP/1.1 200 OK',
  'CACHE-CONTROL: max-age=1800',
  'EXT:',
  `LOCATION: http://${TV.ip}:9197/dmr`,
  'Server: SHP, UPnP/1.0, Samsung UPnP SDK/1.0',
  `ST: ${RENDERER}`,
  `USN: uuid:0ee6b280-00fa-1000-b849-388cef33e2be::${RENDERER}`,
  'Content-Length: 0',
  '',
  '',
].join('\r\n');

const ANNOUNCEMENT_OF_A_DEVICE = [
  'NOTIFY * HTTP/1.1',
  'HOST: 239.255.255.250:1900',
  'NT: upnp:rootdevice',
  'NTS: ssdp:alive',
  `LOCATION: http://${TV.ip}:9197/dmr`,
  'USN: uuid:0ee6b280-00fa-1000-b849-388cef33e2be::upnp:rootdevice',
  '',
  '',
].join('\r\n');

const multicast = (message) => {
  const built = new Packet({ iface: ETHERNET })
    .ethernet()
    .ipv4({ src: ASKER.ip, dst: ssdp.ADDRESS_IPV4, timeToLive: ssdp.HOP_LIMIT })
    .udp({ src: ssdp.PORT, dst: ssdp.PORT })
    .ssdp(message);

  return new Packet({ buffer: built.buffer, iface: ETHERNET });
};

test('port 1900 under UDP is SSDP, and a search is written with what a search needs', () => {
  const parsed = multicast({});
  const search = parsed.layers.SSDP;

  assert.deepEqual(Object.keys(parsed.layers), ['Ethernet', 'IPv4', 'UDP', 'SSDP']);
  assert.equal(udp.PORT_SSDP, ssdp.PORT);

  assert.equal(search.buffer.toString(), [
    'M-SEARCH * HTTP/1.1',
    'HOST: 239.255.255.250:1900',
    'MAN: "ssdp:discover"',
    'MX: 1',
    'ST: ssdp:all',
    '',
    '',
  ].join('\r\n'));

  assert.equal(search.isRequest, true);
  assert.equal(search.method, ssdp.METHOD_SEARCH);
  assert.equal(search.target, '*');
  assert.equal(search.status, null);
  assert.equal(search.error, null);
  assert.deepEqual(search.headers, { host: '239.255.255.250:1900', man: '"ssdp:discover"', mx: '1', st: ssdp.SEARCH_ALL });
});

test('header fields given for a search take the place of the ones filled in', () => {
  const search = multicast({ headers: { ST: ssdp.ROOT_DEVICE, mx: 3, 'User-Agent': 'otw' } }).layers.SSDP;

  assert.deepEqual(search.headers, {
    host: '239.255.255.250:1900',
    man: '"ssdp:discover"',
    mx: '3',
    st: ssdp.ROOT_DEVICE,
    'user-agent': 'otw',
  });

  assert.ok(search.buffer.toString().includes('\r\nUSER-AGENT: otw\r\n'));
});

test('the answer of a device is read: its status and its header fields by lowercase name', () => {
  const answer = new SSDP(Buffer.from(ANSWER_OF_A_DEVICE));

  assert.equal(answer.isRequest, false);
  assert.equal(answer.method, null);
  assert.equal(answer.status, ssdp.STATUS_OK);
  assert.equal(answer.reason, 'OK');
  assert.equal(answer.version, '1.1');
  assert.equal(answer.error, null);

  assert.deepEqual(answer.headers, {
    'cache-control': 'max-age=1800',
    ext: '',
    location: `http://${TV.ip}:9197/dmr`,
    server: 'SHP, UPnP/1.0, Samsung UPnP SDK/1.0',
    st: RENDERER,
    usn: `uuid:0ee6b280-00fa-1000-b849-388cef33e2be::${RENDERER}`,
    'content-length': '0',
  });

  assert.deepEqual(answer.toObject().headers, answer.headers);
});

test('an announcement is a request, and an answer is written by giving its status', () => {
  const announcement = new SSDP(Buffer.from(ANNOUNCEMENT_OF_A_DEVICE));
  const written = new SSDP({ method: ssdp.METHOD_NOTIFY, headers: { nt: ssdp.ROOT_DEVICE, nts: ssdp.ALIVE } });
  const answer = new SSDP({ status: ssdp.STATUS_OK, headers: { st: RENDERER } });

  assert.equal(announcement.isRequest, true);
  assert.equal(announcement.method, ssdp.METHOD_NOTIFY);
  assert.equal(announcement.headers.nts, ssdp.ALIVE);
  assert.equal(written.buffer.toString(), 'NOTIFY * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nNT: upnp:rootdevice\r\nNTS: ssdp:alive\r\n\r\n');
  assert.equal(answer.buffer.toString(), `HTTP/1.1 200 OK\r\nST: ${RENDERER}\r\n\r\n`);
});

test('bytes on port 1900 that are not a message say so', () => {
  const noise = new SSDP(Buffer.from([0x00, 0x01, 0x02, 0x03]));

  assert.equal(noise.error, 'SSDP_BAD_MESSAGE');
  assert.equal(noise.method, null);
  assert.equal(noise.status, null);
  assert.deepEqual(noise.headers, {});
});

test('a filter matches on what the message is', () => {
  const searches = new FilterBuilder().udp({ port: ssdp.PORT }).ssdp({ method: ssdp.METHOD_SEARCH });

  assert.equal(searches.test(multicast({})), true);
  assert.equal(searches.test(multicast({ method: ssdp.METHOD_NOTIFY, headers: { nt: ssdp.ROOT_DEVICE, nts: ssdp.ALIVE } })), false);
});
