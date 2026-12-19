import { strict as assert } from 'node:assert';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { inspect } from 'node:util';
import os from 'node:os';

import otw, { Packet, Wire, icmp, arp, ethernet, dns, dhcp, ntp } from '#lib/index';
import { answerTo } from '#lib/answers';
import { startRepl, keepSettledValue } from '#lib/cli/repl';
import { SPIDER, PAINT, logo, banner } from '#lib/cli/logo';

const ETHERNET = { linktype: 1 };
const US = '192.168.1.10';
const THEM = '140.82.121.4';
const ROUTER = '192.168.1.1';

const packet = () => {
  return new Packet({ iface: ETHERNET }).ethernet();
};

const reparsed = (built) => {
  return new Packet({ buffer: built.buffer, iface: ETHERNET });
};

const QUOTED_LENGTH = 28;

const errorAbout = (original, { from, type, code = 0 }) => {
  const quoted = Buffer.from(original.layers.IPv4.buffer.subarray(0, QUOTED_LENGTH));

  return reparsed(packet().ipv4({ src: from, dst: US }).icmp({ type, code }).payload({ data: quoted }));
};

const fakeSystem = () => {
  const lookups = [];

  return {
    lookups,
    system: {
      platform: 'darwin',
      async lookup(host, { family }) {
        lookups.push(`${host} ${family}`);

        if (host === 'github.com' && family === 4) {
          return { address: THEM, family };
        }

        throw new Error(`getaddrinfo ENOTFOUND ${host}`);
      },
      async provokeNeighbourDiscovery() {},
      async getRoutingTable() {
        return {
          en0: [{ destination: 'default', gateway: ROUTER, prefixLength: 0, family: 'AF_INET', flags: ['U', 'G'], metric: 0 }],
        };
      },
      async getArpTable() {
        return { en0: [{ ipAddr: ROUTER, hwAddr: 'aa:aa:aa:aa:aa:01' }] };
      },
      networkInterfaces() {
        return { en0: [{ address: US, family: 'IPv4', mac: 'bb:bb:bb:bb:bb:10', internal: false }] };
      },
    },
  };
};

test('a destination can be a host name', async () => {
  const { system, lookups } = fakeSystem();
  const wire = otw({ system });

  const first = await wire.packet().ipv4({ dst: 'github.com' }).icmp();
  const second = await wire.packet().ipv4({ dst: 'github.com' }).icmp();
  const literal = await wire.packet().ipv4({ dst: '8.8.8.8' }).icmp();

  assert.equal(first.layers.IPv4.dst, THEM);
  assert.equal(first.layers.IPv4.src, US);
  assert.equal(second.layers.IPv4.dst, THEM);
  assert.equal(literal.layers.IPv4.dst, '8.8.8.8');
  assert.deepEqual(lookups, ['github.com 4']);

  await assert.rejects(wire.packet().ipv4({ dst: 'no.such.host.example' }).icmp().exec(), {
    code: 'ENOTFOUND',
    message: /no\.such\.host\.example has no IPv4 address/,
  });
});

test('the answer to an echo request is its reply, or an error report about it', () => {
  const request = reparsed(packet().ipv4({ src: US, dst: THEM }).icmp({ type: icmp.ECHO_REQUEST, id: 7, sequence: 3 }));
  const isAnswer = answerTo(request);

  const reply = reparsed(packet().ipv4({ src: THEM, dst: US }).icmp({ type: icmp.ECHO_REPLY, id: 7, sequence: 3 }));
  const otherSequence = reparsed(packet().ipv4({ src: THEM, dst: US }).icmp({ type: icmp.ECHO_REPLY, id: 7, sequence: 4 }));
  const fromSomeoneElse = reparsed(packet().ipv4({ src: '1.1.1.1', dst: US }).icmp({ type: icmp.ECHO_REPLY, id: 7, sequence: 3 }));
  const anotherRequest = reparsed(packet().ipv4({ src: US, dst: THEM }).icmp({ type: icmp.ECHO_REQUEST, id: 7, sequence: 4 }));
  const refusedProbe = reparsed(packet().ipv4({ src: US, dst: ROUTER }).udp({ src: 40000, dst: 9 }));
  const expiredOnTheWay = errorAbout(request, { from: '10.9.9.9', type: icmp.TIME_EXCEEDED });
  const anotherExpired = errorAbout(anotherRequest, { from: '10.9.9.9', type: icmp.TIME_EXCEEDED });
  const aboutSomethingElse = errorAbout(refusedProbe, { from: ROUTER, type: icmp.DESTINATION_UNREACHABLE, code: icmp.CODE_PORT_UNREACHABLE });
  const quotingNothing = reparsed(packet().ipv4({ src: '10.9.9.9', dst: US }).icmp({ type: icmp.TIME_EXCEEDED }));
  const unrelated = reparsed(packet().ipv4({ src: THEM, dst: US }).udp({ src: 53, dst: 40000 }));

  assert.equal(isAnswer(reply), true);
  assert.equal(isAnswer(otherSequence), false);
  assert.equal(isAnswer(fromSomeoneElse), false);
  assert.equal(isAnswer(expiredOnTheWay), true);
  assert.equal(isAnswer(anotherExpired), false);
  assert.equal(isAnswer(aboutSomethingElse), false);
  assert.equal(isAnswer(quotingNothing), false);
  assert.equal(isAnswer(unrelated), false);
  assert.equal(isAnswer(request), false);
});

test('the answer to a TCP or UDP packet comes back between the same ports', () => {
  const syn = reparsed(packet().ipv4({ src: US, dst: THEM }).tcp({ src: 40000, dst: 443, flags: { syn: 1 } }));
  const synAck = reparsed(packet().ipv4({ src: THEM, dst: US }).tcp({ src: 443, dst: 40000, flags: { syn: 1, ack: 1 } }));
  const otherConnection = reparsed(packet().ipv4({ src: THEM, dst: US }).tcp({ src: 443, dst: 40001, flags: { syn: 1, ack: 1 } }));

  assert.equal(answerTo(syn)(synAck), true);
  assert.equal(answerTo(syn)(otherConnection), false);

  const query = reparsed(packet().ipv4({ src: US, dst: '8.8.8.8' }).udp({ src: 40000, dst: 9 }));
  const toAnotherPort = reparsed(packet().ipv4({ src: US, dst: '8.8.8.8' }).udp({ src: 40000, dst: 10 }));
  const refused = errorAbout(query, { from: '8.8.8.8', type: icmp.DESTINATION_UNREACHABLE, code: icmp.CODE_PORT_UNREACHABLE });
  const anotherRefused = errorAbout(toAnotherPort, { from: '8.8.8.8', type: icmp.DESTINATION_UNREACHABLE, code: icmp.CODE_PORT_UNREACHABLE });
  const echoed = reparsed(packet().ipv4({ src: '8.8.8.8', dst: US }).udp({ src: 9, dst: 40000 }));

  assert.equal(answerTo(query)(refused), true);
  assert.equal(answerTo(query)(anotherRefused), false);
  assert.equal(answerTo(query)(echoed), true);
  assert.equal(answerTo(query)(synAck), false);
});

test('the answer to a DNS query carries its identifier', () => {
  const RESOLVER = '8.8.8.8';
  const question = { name: 'example.com', type: dns.TYPE_A };
  const query = reparsed(packet().ipv4({ src: US, dst: RESOLVER }).udp({ src: 40000 }).dns({ id: 7, questions: [question] }));
  const response = reparsed(packet().ipv4({ src: RESOLVER, dst: US }).udp({ src: dns.PORT, dst: 40000 }).dns({ id: 7, qr: 1, questions: [question] }));
  const toAnotherQuery = reparsed(packet().ipv4({ src: RESOLVER, dst: US }).udp({ src: dns.PORT, dst: 40000 }).dns({ id: 8, qr: 1, questions: [question] }));
  const fromSomeoneElse = reparsed(packet().ipv4({ src: '1.1.1.1', dst: US }).udp({ src: dns.PORT, dst: 40000 }).dns({ id: 7, qr: 1, questions: [question] }));
  const refused = errorAbout(query, { from: RESOLVER, type: icmp.DESTINATION_UNREACHABLE, code: icmp.CODE_PORT_UNREACHABLE });

  assert.equal(answerTo(query)(response), true);
  assert.equal(answerTo(query)(refused), true);
  assert.equal(answerTo(query)(toAnotherQuery), false);
  assert.equal(answerTo(query)(fromSomeoneElse), false);
  assert.equal(answerTo(query)(query), false);
});

test('the answer to a DHCP request carries its transaction, wherever it comes from', () => {
  const SERVER = '192.168.1.1';
  const discover = reparsed(packet().ipv4({ src: '0.0.0.0', dst: '255.255.255.255' }).udp().dhcp({ transactionId: 0x1234 }));
  const offer = reparsed(packet().ipv4({ src: SERVER, dst: '255.255.255.255' }).udp({ src: dhcp.SERVER_PORT, dst: dhcp.CLIENT_PORT }).dhcp({ opCode: dhcp.BOOT_REPLY, transactionId: 0x1234 }));
  const offerToSomeoneElse = reparsed(packet().ipv4({ src: SERVER, dst: '255.255.255.255' }).udp({ src: dhcp.SERVER_PORT, dst: dhcp.CLIENT_PORT }).dhcp({ opCode: dhcp.BOOT_REPLY, transactionId: 0x9999 }));
  const anotherDiscover = reparsed(packet().ipv4({ src: '0.0.0.0', dst: '255.255.255.255' }).udp().dhcp({ transactionId: 0x1234, hops: 1 }));
  const unrelated = reparsed(packet().ipv4({ src: SERVER, dst: US }).udp({ src: 67, dst: 68 }));

  assert.equal(answerTo(discover)(offer), true);
  assert.equal(answerTo(discover)(offerToSomeoneElse), false);
  assert.equal(answerTo(discover)(anotherDiscover), false);
  assert.equal(answerTo(discover)(unrelated), false);
});

test('the answer to an NTP request repeats the time the request was sent at', () => {
  const SERVER = '162.159.200.1';
  const sentAt = new Date('2026-01-02T03:04:05.250Z');
  const request = reparsed(packet().ipv4({ src: US, dst: SERVER }).udp({ src: 40000 }).ntp({ transmitTimestamp: sentAt }));
  const reply = reparsed(packet().ipv4({ src: SERVER, dst: US }).udp({ src: ntp.PORT, dst: 40000 }).ntp({ mode: ntp.MODE_SERVER, originTimestamp: sentAt, transmitTimestamp: new Date() }));
  const toAnotherRequest = reparsed(packet().ipv4({ src: SERVER, dst: US }).udp({ src: ntp.PORT, dst: 40000 }).ntp({ mode: ntp.MODE_SERVER, originTimestamp: new Date('2026-01-02T03:04:06.000Z') }));
  const fromSomeoneElse = reparsed(packet().ipv4({ src: '1.1.1.1', dst: US }).udp({ src: ntp.PORT, dst: 40000 }).ntp({ mode: ntp.MODE_SERVER, originTimestamp: sentAt }));

  assert.equal(answerTo(request)(reply), true);
  assert.equal(answerTo(request)(toAnotherRequest), false);
  assert.equal(answerTo(request)(fromSomeoneElse), false);
  assert.equal(answerTo(request)(request), false);
});

test('the answer to an ARP request tells who has the address', () => {
  const whoHas = reparsed(new Packet({ iface: ETHERNET })
    .ethernet({ dst: ethernet.BROADCAST })
    .arp({ opcode: arp.WHO_HAS, protocolSrc: US, protocolDst: ROUTER }));

  const isAt = reparsed(packet().arp({ opcode: arp.IS_AT, protocolSrc: ROUTER, protocolDst: US, hardwareSrc: 'aa:aa:aa:aa:aa:01' }));
  const someoneElse = reparsed(packet().arp({ opcode: arp.IS_AT, protocolSrc: '192.168.1.77', protocolDst: US }));

  assert.equal(answerTo(whoHas)(isAt), true);
  assert.equal(answerTo(whoHas)(someoneElse), false);
  assert.equal(answerTo(whoHas)(whoHas), false);
});

test('an ARP packet is a request unless it says otherwise, and an operation that does not exist is refused', () => {
  const unsaid = reparsed(packet().arp({ protocolSrc: US, protocolDst: ROUTER }));
  const isAt = reparsed(packet().arp({ opcode: arp.IS_AT, protocolSrc: ROUTER, protocolDst: US }));
  const unrelated = reparsed(packet().ipv4({ src: THEM, dst: US }).tcp({ src: 993, dst: 51112 }));

  assert.equal(unsaid.layers.ARP.opcode, arp.WHO_HAS);
  assert.equal(answerTo(unsaid)(isAt), true);
  assert.equal(answerTo(unsaid)(unrelated), false);
  assert.equal(reparsed(packet().arp({ opcode: 2 })).layers.ARP.opcode, arp.IS_AT);

  assert.throws(() => packet().arp({ opcode: 'who-is' }).buffer, { code: 'EINVAL', message: /'who-has' or 'is-at', not "who-is"/ });
});

test('send().expect() without a filter waits for the answer to what was sent', async () => {
  const { system } = fakeSystem();
  let device;

  const wire = otw({
    system: {
      ...system,
      openDevice: () => {
        device = new PassThrough({ objectMode: true });

        device.expect = function(matches, { timeout = 1000 } = {}) {
          return new Promise((resolve) => {
            const timer = setTimeout(() => {
              resolve(null);
            }, timeout);

            this.on('data', (candidate) => {
              if (matches(candidate)) {
                clearTimeout(timer);
                resolve(candidate);
              }
            });
          });
        };

        return device;
      },
    },
  });

  const request = wire.packet().ipv4({ dst: 'github.com' }).icmp({ type: icmp.ECHO_REQUEST, id: 9, sequence: 1 });
  const waiting = wire.send(request).expect(undefined, { timeout: 2000 });

  await wire.send(request);

  const noise = reparsed(packet().ipv4({ src: '1.1.1.1', dst: US }).udp({ src: 53, dst: 40000 }));
  const reply = reparsed(packet().ipv4({ src: THEM, dst: US }).icmp({ type: icmp.ECHO_REPLY, id: 9, sequence: 1 }));

  device.write(noise);
  device.write(reply);

  const answer = await waiting;

  assert.equal(answer.layers.IPv4.src, THEM);
  assert.equal(answer.layers.ICMP.type, icmp.ECHO_REPLY);

  device.destroy();
});

test('the shell keeps the settled value of a plain assignment', async () => {
  const context = {};
  const pending = Promise.resolve('settled');

  context.r = pending;
  keepSettledValue('r = somethingAsync()', context, pending, 'settled');
  assert.equal(context.r, 'settled');

  context.other = pending;
  keepSettledValue('r == other', context, pending, 'changed');
  keepSettledValue('other.then(x => x)', context, pending, 'changed');
  assert.equal(context.other, pending);
  assert.equal(context.r, 'settled');

  const input = new PassThrough();
  const output = new PassThrough();
  const printed = [];

  output.on('data', (chunk) => {
    printed.push(chunk.toString());
  });

  const { finished } = startRepl({ iface: 'lo0', version: '0.0.0', input, output });

  input.write('answer = Promise.resolve({ value: 41 })\n');
  input.write('answer.value + 1\n');
  input.write('.exit\n');

  await finished;

  assert.ok(printed.join('').includes('42'));

  Wire.defaults.iface = null;

  for (const name of ['wire', 'otw', 'docs', 'pcap', 'icmp', 'dns', 'tcp', 'udp', 'answer']) {
    delete globalThis[name];
  }
});

test('the logo is the spider of the project, with an ink for every glyph', () => {
  const GLYPHS = /^[ #*%+=&@:]*$/;
  const INKS = /^[ kwcelmhERrqd]*$/;
  const width = SPIDER[0].length;

  assert.equal(SPIDER.length, PAINT.length);
  assert.ok(SPIDER.every(row => row.length === width));
  assert.ok(PAINT.every(row => row.length === width));
  assert.ok(SPIDER.every(row => GLYPHS.test(row)));
  assert.ok(PAINT.every(row => INKS.test(row)));

  SPIDER.forEach((row, rowIndex) => {
    [...row].forEach((glyph, column) => {
      assert.equal(glyph === ' ', PAINT[rowIndex][column] === ' ', `row ${rowIndex}, column ${column}`);
    });
  });
});

test('the banner shows the logo with or without colours when the terminal has room for it', () => {
  const WIDE = { columns: 120, rows: 40 };
  const phrase = 'SYN. SYN. SYN.';
  const plain = banner({ version: '1.2.3', iface: 'en0', phrase, ...WIDE });
  const painted = banner({ version: '1.2.3', iface: 'en0', color: true, phrase, ...WIDE });
  const ESCAPE = '\x1b[';

  assert.ok(!plain.includes(ESCAPE));
  assert.deepEqual(logo().map(row => row.trimEnd()), plain.split('\n').map(line => line.slice(0, SPIDER[0].length).trimEnd()));
  assert.ok(plain.includes('over-the-wire 1.2.3'));
  assert.ok(plain.includes('on en0'));
  assert.ok(plain.includes(phrase));
  assert.ok(plain.includes("p = wire.p.ipv4({ dst: 'github.com' }).icmp()"));
  assert.ok(plain.includes('r.ipv4.src'));
  assert.ok(!banner({ version: '1.2.3', phrase, ...WIDE }).includes('on '));
  assert.ok(painted.includes(ESCAPE));
  assert.equal(painted.split('\n').length, SPIDER.length);
});

test('the banner fits the terminal: a smaller spider in colour, no spider when there is no room', () => {
  const phrase = 'SYN. SYN. SYN.';
  const narrow = banner({ version: '1.2.3', iface: 'en0', phrase, columns: 80, rows: 24 });
  const smaller = banner({ version: '1.2.3', iface: 'en0', color: true, phrase, columns: 80, rows: 24 });
  const tiny = banner({ version: '1.2.3', iface: 'en0', color: true, phrase, columns: 40, rows: 10 });

  assert.ok(!narrow.includes(SPIDER[0].trim()));
  assert.ok(narrow.startsWith('over-the-wire 1.2.3  on en0'));
  assert.ok(narrow.includes(phrase));
  assert.ok(smaller.split('\n').length < SPIDER.length);
  assert.ok(smaller.split('\n').length > narrow.split('\n').length);
  assert.ok(smaller.includes('over-the-wire 1.2.3'));
  assert.ok(tiny.includes('over-the-wire 1.2.3'));
  assert.equal(tiny.split('\n').length, narrow.split('\n').length);
});

test('layers and the wire print as what they mean, not as what they are made of', () => {
  const built = reparsed(packet().ipv4({ src: US, dst: THEM }).tcp({ src: 40000, dst: 443, flags: { syn: 1 } }).payload({ data: Buffer.from('hi') }));

  assert.equal(inspect(built.layers.Ethernet), "Ethernet { dst: '00:00:00:00:00:00', src: '00:00:00:00:00:00', type: 2048 }");
  assert.match(inspect(built.layers.IPv4), /^IPv4 \{[\s\S]*src: '192\.168\.1\.10',\s+dst: '140\.82\.121\.4'/);
  assert.match(inspect(built.layers.TCP), /flags: \{[^}]*syn: 1/);
  assert.ok(!inspect(built.layers).includes('_buf'));
  assert.ok(!inspect(built.layers).includes('Proxy'));
  assert.equal(inspect(built.layers.Payload), 'Payload { data: <Buffer 68 69> }');

  assert.equal(inspect(otw()), '<Wire interface chosen by the routing table>');
  assert.equal(inspect(otw({ iface: 'en0' })), '<Wire en0>');
});

test('streams print as what they are doing, not as what a stream is made of', async () => {
  const { SocketStream, socket, Pcap, topology } = await import('#lib/index');
  const { LiveDevice } = Pcap;
  const [loopback] = Object.entries(os.networkInterfaces()).find(([, entries]) => entries.some(entry => entry.internal));

  const device = new LiveDevice({ iface: loopback, filter: 'tcp port 80' });
  const closed = new Promise((resolve) => {
    device.once('close', resolve);
  });
  device.on('error', () => {});

  assert.equal(inspect(device), `<LiveDevice ${loopback} | not open yet | filter tcp port 80>`);

  device.destroy();
  await closed;

  assert.equal(inspect(device), `<LiveDevice ${loopback} | closed | filter tcp port 80>`);

  const described = new SocketStream({ domain: socket.AF_INET, type: socket.SOCK_DGRAM, kind: 'inet dgram' });
  const bare = new SocketStream({ domain: socket.AF_INET, type: socket.SOCK_DGRAM });

  assert.equal(inspect(described), '<SocketStream inet dgram | open>');
  assert.equal(inspect(bare), `<SocketStream family ${socket.AF_INET}, type ${socket.SOCK_DGRAM}, protocol 0 | open>`);

  described.destroy();
  bare.destroy();

  assert.equal(inspect(described), '<SocketStream inet dgram | closed>');

  assert.equal(inspect(topology()), '<Topology 0 devices | 0 links | 0 packets>');
  assert.equal(inspect(Pcap.createReadStream({ format: 'pcapng' })), '<PcapNGInputStream reading>');
  assert.equal(inspect(Pcap.createReadStream({ format: 'pcap' })), '<PcapInputStream reading>');
  assert.equal(inspect(Pcap.createWriteStream({ format: 'pcapng' })), '<PcapNGOutputStream writing>');
  assert.equal(inspect(Pcap.createWriteStream({ format: 'pcap' })), '<PcapOutputStream writing>');
});
