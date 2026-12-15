import { strict as assert } from 'node:assert';
import test from 'node:test';

import otw from '#lib/index';
import { Packet } from '#lib/packet';
import { PacketBuilder } from '#lib/packetBuilder';

const GATEWAY = '192.168.1.1';
const GATEWAY_MAC = 'aa:aa:aa:aa:aa:01';
const NEIGHBOUR = '192.168.1.50';
const NEIGHBOUR_MAC = 'aa:aa:aa:aa:aa:50';
const OWN_ADDRESS = '192.168.1.10';
const OWN_MAC = 'bb:bb:bb:bb:bb:10';

const fakeSystem = () => {
  const calls = { routes: 0, neighbours: 0, provoked: [] };
  const discoveredAfterProvoking = {};

  const system = {
    platform: 'darwin',
    discoveredAfterProvoking,
    async provokeNeighbourDiscovery(address, iface) {
      calls.provoked.push(`${address} on ${iface}`);
    },
    async getRoutingTable() {
      calls.routes++;
      return {
        en0: [
          { destination: 'default', gateway: GATEWAY, prefixLength: 0, family: 'AF_INET', flags: ['U', 'G'], metric: 0 },
          { destination: '192.168.1.0', gateway: '0.0.0.0', prefixLength: 24, family: 'AF_INET', flags: ['U'], metric: 0 },
        ],
        utun0: [
          { destination: '10.8.0.0', gateway: '0.0.0.0', prefixLength: 16, family: 'AF_INET', flags: ['U'], metric: 0 },
        ],
        lo0: [
          { destination: '127.0.0.0', gateway: '0.0.0.0', prefixLength: 8, family: 'AF_INET', flags: ['U'], metric: 0 },
        ],
      };
    },
    async getArpTable() {
      calls.neighbours++;
      const answeredSinceProvoked = calls.provoked
        .map(provoked => discoveredAfterProvoking[provoked.split(' ')[0]])
        .filter(entry => entry !== undefined);

      return {
        en0: [
          { ipAddr: GATEWAY, hwAddr: GATEWAY_MAC },
          { ipAddr: NEIGHBOUR, hwAddr: NEIGHBOUR_MAC },
          { ipAddr: '192.168.1.77', hwAddr: '(incomplete)' },
          { ipAddr: 'fe80::aaaa', hwAddr: 'aa:aa:aa:aa:aa:06' },
          ...answeredSinceProvoked,
        ],
      };
    },
    networkInterfaces() {
      return {
        en0: [
          { address: 'fe80::1', family: 'IPv6', mac: OWN_MAC, internal: false },
          { address: OWN_ADDRESS, family: 'IPv4', mac: OWN_MAC, internal: false },
        ],
        utun0: [
          { address: '10.8.0.2', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false },
        ],
        lo0: [
          { address: '127.0.0.1', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true },
        ],
      };
    },
  };

  return { system, calls };
};

test('otw() is callable and still carries the existing exports', () => {
  assert.equal(typeof otw, 'function');
  assert.equal(otw.Packet, Packet);
  assert.equal(typeof otw.Pcap.createReadStream, 'function');
  assert.ok(otw() instanceof otw.Wire);
});

test('awaiting a packet fills in what the host stack would', async () => {
  const { system } = fakeSystem();
  const wire = otw({ system });

  const builder = wire.packet()
    .ipv4({ dst: '8.8.8.8' })
    .icmp({ type: 8, id: 1, sequence: 1 });

  assert.ok(builder instanceof PacketBuilder);

  const pkt = await builder;

  assert.ok(pkt instanceof Packet);
  assert.equal(typeof pkt.then, 'undefined');
  assert.deepEqual(Object.keys(pkt.layers), ['Ethernet', 'IPv4', 'ICMP']);
  assert.equal(pkt.layers.Ethernet.src, OWN_MAC);
  assert.equal(pkt.layers.Ethernet.dst, GATEWAY_MAC);
  assert.equal(pkt.layers.Ethernet.type, 0x0800);
  assert.equal(pkt.layers.IPv4.src, OWN_ADDRESS);
  assert.equal(pkt.layers.IPv4.dst, '8.8.8.8');
  assert.equal(pkt.layers.IPv4.protocol, 1);
  assert.equal(pkt.iface.name, 'en0');
});

test('on-link destinations use their own link-layer address', async () => {
  const { system } = fakeSystem();
  const pkt = await otw({ system }).packet().ipv4({ dst: NEIGHBOUR }).udp({ src: 1, dst: 2 });

  assert.equal(pkt.layers.Ethernet.dst, NEIGHBOUR_MAC);
});

test('explicit fields win over resolution', async () => {
  const { system } = fakeSystem();

  const pkt = await otw({ system }).packet()
    .ethernet({ dst: '11:11:11:11:11:11' })
    .ipv4({ src: '1.2.3.4', dst: '8.8.8.8' })
    .udp({ src: 1, dst: 2 });

  assert.equal(pkt.layers.Ethernet.dst, '11:11:11:11:11:11');
  assert.equal(pkt.layers.Ethernet.src, OWN_MAC);
  assert.equal(pkt.layers.IPv4.src, '1.2.3.4');
});

test('broadcast and multicast need no neighbour lookup', async () => {
  const { system, calls } = fakeSystem();
  const wire = otw({ system });

  const broadcast = await wire.packet().ipv4({ dst: '255.255.255.255' }).udp({ src: 68, dst: 67 });
  const multicast = await wire.packet().ipv4({ dst: '224.0.0.251' }).udp({ src: 5353, dst: 5353 });

  assert.equal(broadcast.layers.Ethernet.dst, 'ff:ff:ff:ff:ff:ff');
  assert.equal(multicast.layers.Ethernet.dst, '01:00:5e:00:00:fb');
  assert.equal(calls.neighbours, 0);
});

test('without await the packet is built exactly as written', () => {
  const { system, calls } = fakeSystem();

  const builder = otw({ system }).packet()
    .ipv4({ dst: '8.8.8.8' })
    .udp({ src: 1, dst: 2 });

  const pkt = builder.build();

  assert.deepEqual(Object.keys(pkt.layers), ['IPv4', 'UDP']);
  assert.equal(pkt.layers.IPv4.src, '0.0.0.0');
  assert.equal(builder.buffer.length, 20 + 8);
  assert.equal(calls.routes + calls.neighbours, 0);
});

test('a builder resolves once and cannot be extended afterwards', async () => {
  const { system, calls } = fakeSystem();
  const builder = otw({ system }).packet().ipv4({ dst: '8.8.8.8' });

  const first = await builder;
  const second = await builder.exec();

  assert.equal(first, second);
  assert.equal(calls.routes, 1);
  assert.throws(() => builder.udp({ src: 1, dst: 2 }), /already resolved/);
});

test('lookups are cached per context until flushed', async () => {
  const { system, calls } = fakeSystem();
  const wire = otw({ system });

  await wire.packet().ipv4({ dst: '8.8.8.8' });
  await wire.packet().ipv4({ dst: NEIGHBOUR });
  assert.equal(calls.routes, 1);
  assert.equal(calls.neighbours, 1);

  wire.flush();
  await wire.packet().ipv4({ dst: '8.8.8.8' });
  assert.equal(calls.routes, 2);
  assert.equal(calls.neighbours, 2);
});

test('resolution failures say what is missing', async () => {
  const { system, calls } = fakeSystem();
  const wire = otw({ system, neighbourTimeoutMs: 60 });

  await assert.rejects(wire.packet().ipv4({ dst: '192.168.1.99' }).exec(), { code: 'ENONEIGHBOUR' });
  assert.deepEqual(calls.provoked, ['192.168.1.99 on en0']);
  await assert.rejects(otw({ system, iface: 'en9' }).packet().ipv4({ dst: '8.8.8.8' }).exec(), { code: 'ENOROUTE' });
});

test('a context bound to an interface routes through it', async () => {
  const { system } = fakeSystem();
  const pkt = await otw({ system, iface: 'en0' }).packet().ipv4({ dst: '10.8.0.9' }).udp({ src: 1, dst: 2 });

  assert.equal(pkt.iface.name, 'en0');
  assert.equal(pkt.layers.Ethernet.dst, GATEWAY_MAC);
});

test('packets without an IP destination resolve to what was written', async () => {
  const { system, calls } = fakeSystem();

  const pkt = await otw({ system }).packet()
    .ethernet({ src: OWN_MAC, dst: 'ff:ff:ff:ff:ff:ff' })
    .arp({ opcode: 'who-has', hardwareSrc: OWN_MAC, protocolSrc: OWN_ADDRESS, protocolDst: GATEWAY });

  assert.deepEqual(Object.keys(pkt.layers), ['Ethernet', 'ARP']);
  assert.equal(calls.routes + calls.neighbours, 0);
});

test('an awaited ARP request gets the addresses of the interface and an Ethernet header', async () => {
  const { system } = fakeSystem();
  const pkt = await otw({ system }).packet().arp({ opcode: 'who-has', protocolDst: NEIGHBOUR });

  assert.deepEqual(Object.keys(pkt.layers), ['Ethernet', 'ARP']);
  assert.equal(pkt.layers.Ethernet.src, OWN_MAC);
  assert.equal(pkt.layers.Ethernet.dst, 'ff:ff:ff:ff:ff:ff');
  assert.equal(pkt.layers.Ethernet.type, 0x0806);
  assert.equal(pkt.layers.ARP.hardwareSrc, OWN_MAC);
  assert.equal(pkt.layers.ARP.protocolSrc, OWN_ADDRESS);
  assert.equal(pkt.layers.ARP.protocolDst, NEIGHBOUR);
  assert.equal(pkt.iface.name, 'en0');
});

test('what is written in an ARP packet is kept when awaited', async () => {
  const { system } = fakeSystem();
  const wire = otw({ system });

  const spoofed = await wire.packet()
    .ethernet({ dst: GATEWAY_MAC })
    .arp({ opcode: 'who-has', hardwareSrc: '11:11:11:11:11:11', protocolSrc: '192.168.1.200', protocolDst: GATEWAY });

  assert.equal(spoofed.layers.Ethernet.dst, GATEWAY_MAC);
  assert.equal(spoofed.layers.Ethernet.src, OWN_MAC);
  assert.equal(spoofed.layers.ARP.hardwareSrc, '11:11:11:11:11:11');
  assert.equal(spoofed.layers.ARP.protocolSrc, '192.168.1.200');

  const reply = await wire.packet().arp({ opcode: 'is-at', hardwareDst: NEIGHBOUR_MAC, protocolDst: NEIGHBOUR });

  assert.equal(reply.layers.Ethernet.dst, NEIGHBOUR_MAC);
  assert.equal(reply.layers.ARP.hardwareSrc, OWN_MAC);
});

test('without await an ARP packet is left as written', () => {
  const { system, calls } = fakeSystem();
  const pkt = otw({ system }).packet().arp({ opcode: 'who-has', protocolDst: NEIGHBOUR }).build();

  assert.deepEqual(Object.keys(pkt.layers), ['ARP']);
  assert.equal(pkt.layers.ARP.hardwareSrc, '00:00:00:00:00:00');
  assert.equal(pkt.layers.ARP.protocolSrc, '0.0.0.0');
  assert.equal(calls.routes, 0);
});

test('ARP cannot be resolved on an interface without a hardware address or without an IPv4 address', async () => {
  const { system } = fakeSystem();
  const interfaces = system.networkInterfaces();

  await assert.rejects(otw({ system }).packet().arp({ opcode: 'who-has', protocolDst: '10.8.0.9' }).exec(), { code: 'ENOHARDWARE' });

  system.networkInterfaces = () => {
    return { ...interfaces, en0: interfaces.en0.filter(({ family }) => family !== 'IPv4') };
  };

  await assert.rejects(otw({ system }).packet().arp({ opcode: 'who-has', protocolDst: NEIGHBOUR }).exec(), { code: 'ENOADDRESS' });
});

test('a UDP datagram goes to the port of the layer it carries, awaited or not', () => {
  const wire = otw({ system: fakeSystem().system });
  const portsOf = (builder) => {
    const { src, dst } = builder.build().layers.UDP;
    return { src, dst };
  };

  assert.deepEqual(portsOf(wire.packet().ipv4({ dst: '8.8.8.8' }).udp().dns({ questions: [{ name: 'example.com' }] })), { src: 0, dst: 53 });
  assert.deepEqual(portsOf(wire.packet().ipv4({ dst: '8.8.8.8' }).udp().ntp()), { src: 0, dst: 123 });
  assert.deepEqual(portsOf(wire.packet().ipv4({ dst: '255.255.255.255' }).udp().dhcp()), { src: 68, dst: 67 });
  assert.deepEqual(portsOf(wire.packet().ipv4({ dst: '224.0.0.251' }).udp().mdns()), { src: 5353, dst: 5353 });
  assert.deepEqual(portsOf(wire.packet().ipv4({ dst: '8.8.8.8' }).udp().payload({ data: Buffer.from('x') })), { src: 0, dst: 0 });
  assert.deepEqual(portsOf(wire.packet().ipv4({ dst: '8.8.8.8' }).udp({ src: 7, dst: 5300 }).dns()), { src: 7, dst: 5300 });
});

test('an awaited UDP datagram leaves from a random ephemeral port unless one is written', async () => {
  const wire = otw({ system: fakeSystem().system });
  const query = () => wire.packet().ipv4({ dst: '8.8.8.8' }).udp().dns({ id: 1, questions: [{ name: 'example.com' }] });
  const sources = new Set();

  for (let attempt = 0; attempt < 8; attempt++) {
    const { src, dst } = (await query()).layers.UDP;

    assert.ok(src >= 49152 && src <= 65535, `${src}`);
    assert.equal(dst, 53);
    sources.add(src);
  }

  assert.ok(sources.size > 1);
  assert.equal((await wire.packet().ipv4({ dst: '8.8.8.8' }).udp({ src: 5000 }).dns({ id: 1 })).layers.UDP.src, 5000);
  assert.equal((await wire.packet().ipv4({ dst: '224.0.0.251' }).udp().mdns()).layers.UDP.src, 5353);
  assert.equal(query().build().layers.UDP.src, 0);
});

test('a TCP segment opens a connection by default, and awaited it leaves from a random port with a random sequence number', async () => {
  const wire = otw({ system: fakeSystem().system });
  const described = wire.packet().ipv4({ dst: '8.8.8.8' }).tcp({ dst: 80 }).build().layers.TCP;

  assert.equal(described.src, 0);
  assert.equal(described.seq, 0);
  assert.deepEqual({ ...described.flags }, { reserved: 0, cwr: 0, ece: 0, urg: 0, ack: 0, psh: 0, rst: 0, syn: 1, fin: 0 });

  const first = (await wire.packet().ipv4({ dst: '8.8.8.8' }).tcp({ dst: 80 })).layers.TCP;
  const second = (await wire.packet().ipv4({ dst: '8.8.8.8' }).tcp({ dst: 80 })).layers.TCP;

  assert.ok(first.src >= 49152 && first.src <= 65535, `${first.src}`);
  assert.ok(first.seq > 0);
  assert.notEqual(first.seq, second.seq);
  assert.equal(first.flags.syn, 1);
  assert.equal(first.dst, 80);
});

test('what is written in a TCP segment is kept when awaited', async () => {
  const wire = otw({ system: fakeSystem().system });
  const segment = (await wire.packet().ipv4({ dst: '8.8.8.8' }).tcp({ src: 1234, dst: 80, seq: 7, flags: { ack: 1 } })).layers.TCP;

  assert.equal(segment.src, 1234);
  assert.equal(segment.seq, 7);
  assert.equal(segment.flags.ack, 1);
  assert.equal(segment.flags.syn, 0);
});

test('a DNS query asks for recursion by default and gets a random identifier when awaited', async () => {
  const wire = otw({ system: fakeSystem().system });
  const query = () => wire.packet().ipv4({ dst: '8.8.8.8' }).udp().dns({ questions: [{ name: 'example.com' }] });
  const described = query().build().layers.DNS;

  assert.equal(described.id, 0);
  assert.equal(described.rd, 1);
  assert.equal(wire.packet().udp().dns({ qr: 1 }).build().layers.DNS.rd, 0);
  assert.equal(wire.packet().udp().dns({ rd: 0 }).build().layers.DNS.rd, 0);

  const identifiers = new Set();

  for (let attempt = 0; attempt < 8; attempt++) {
    identifiers.add((await query()).layers.DNS.id);
  }

  assert.ok(identifiers.size > 1);
  assert.ok(!identifiers.has(0));
  assert.equal((await wire.packet().ipv4({ dst: '8.8.8.8' }).udp().dns({ id: 99 })).layers.DNS.id, 99);
  assert.equal((await wire.packet().ipv4({ dst: '224.0.0.251' }).udp().mdns()).layers.MDNS.id, 0);
});

test('a DHCP message is a DHCP message without a single field written', () => {
  const wire = otw({ system: fakeSystem().system });
  const described = wire.packet().ipv4().udp().dhcp().build().layers.DHCP;

  assert.equal(described.opCode, 1);
  assert.equal(described.hardwareType, 1);
  assert.equal(described.hardwareAddressLength, 6);
  assert.equal(described.magicNumber, 0x63825363);
  assert.equal(described.transactionId, 0);
  assert.equal(described.clientHardwareAddress, '00:00:00:00:00:00');
  assert.equal(wire.packet().udp().dhcp({ opCode: 2 }).build().layers.DHCP.opCode, 2);
});

test('an awaited DHCP request speaks as a host without an address, in the name of the interface', async () => {
  const { system } = fakeSystem();
  const interfaces = system.networkInterfaces();

  system.networkInterfaces = () => {
    return { ...interfaces, en0: interfaces.en0.filter(({ family }) => family !== 'IPv4') };
  };

  const wire = otw({ system });
  const discover = () => wire.packet().ipv4().udp().dhcp({ options: [{ type: 53, value: Buffer.from([1]) }] });
  const first = await discover();
  const second = await discover();

  assert.deepEqual(Object.keys(first.layers), ['Ethernet', 'IPv4', 'UDP', 'DHCP']);
  assert.equal(first.iface.name, 'en0');
  assert.equal(first.layers.Ethernet.src, OWN_MAC);
  assert.equal(first.layers.Ethernet.dst, 'ff:ff:ff:ff:ff:ff');
  assert.equal(first.layers.IPv4.src, '0.0.0.0');
  assert.equal(first.layers.IPv4.dst, '255.255.255.255');
  assert.equal(first.layers.UDP.src, 68);
  assert.equal(first.layers.UDP.dst, 67);
  assert.equal(first.layers.DHCP.clientHardwareAddress, OWN_MAC);
  assert.ok(first.layers.DHCP.transactionId > 0);
  assert.notEqual(first.layers.DHCP.transactionId, second.layers.DHCP.transactionId);
});

test('what is written in a DHCP request is kept when awaited', async () => {
  const wire = otw({ system: fakeSystem().system });

  const renewal = await wire.packet()
    .ipv4({ src: OWN_ADDRESS, dst: GATEWAY })
    .udp()
    .dhcp({ transactionId: 0xdeadbeef, clientHardwareAddress: '11:11:11:11:11:11' });

  assert.equal(renewal.layers.IPv4.src, OWN_ADDRESS);
  assert.equal(renewal.layers.IPv4.dst, GATEWAY);
  assert.equal(renewal.layers.Ethernet.dst, GATEWAY_MAC);
  assert.equal(renewal.layers.DHCP.transactionId, 0xdeadbeef);
  assert.equal(renewal.layers.DHCP.clientHardwareAddress, '11:11:11:11:11:11');
});

test('an awaited echo request gets a random identifier, on IPv4 and on IPv6', async () => {
  const wire = otw({ system: fakeSystem().system });
  const identifiersOf = async (describe, layerName) => {
    const identifiers = new Set();

    for (let attempt = 0; attempt < 8; attempt++) {
      identifiers.add((await describe()).layers[layerName].toObject().id);
    }

    return identifiers;
  };

  const overIpv4 = await identifiersOf(() => wire.packet().ipv4({ dst: '8.8.8.8' }).icmp(), 'ICMP');
  const overIpv6 = await identifiersOf(() => wire.packet().ipv6({ src: 'fe80::1' }).icmpv6(), 'ICMPv6');

  assert.ok(overIpv4.size > 1);
  assert.ok(overIpv6.size > 1);
  assert.ok(!overIpv6.has(undefined));
  assert.ok(!overIpv4.has(0));

  assert.equal(wire.packet().ipv4({ dst: '8.8.8.8' }).icmp().build().layers.ICMP.toObject().id, 0);
  assert.equal((await wire.packet().ipv4({ dst: '8.8.8.8' }).icmp({ id: 5, sequence: 2 })).layers.ICMP.toObject().id, 5);
  assert.equal((await wire.packet().ipv4({ dst: '8.8.8.8' }).icmp({ type: 0 })).layers.ICMP.toObject().id, 0);
});

test('an awaited NTP request carries the time it was sent at', async () => {
  const wire = otw({ system: fakeSystem().system });
  const before = Date.now();
  const request = await wire.packet().ipv4({ dst: '8.8.8.8' }).udp().ntp();
  const sentAt = request.layers.NTP.transmitTimestamp.getTime();

  assert.ok(sentAt >= before && sentAt <= Date.now(), `${sentAt}`);
  assert.equal(request.layers.UDP.dst, 123);

  const written = new Date('2020-01-02T03:04:05.000Z');
  const described = wire.packet().ipv4({ dst: '8.8.8.8' }).udp().ntp();

  assert.equal((await wire.packet().ipv4({ dst: '8.8.8.8' }).udp().ntp({ transmitTimestamp: written })).layers.NTP.transmitTimestamp.getTime(), written.getTime());
  assert.equal(described.build().layers.NTP.transmitTimestamp, null);
  assert.equal((await wire.packet().ipv4({ dst: '8.8.8.8' }).udp({ src: 123 }).ntp({ mode: 4 })).layers.NTP.transmitTimestamp, null);
});

test('registered layers join both builders', async () => {
  class Heartbeat {
    name = 'Heartbeat';

    constructor(data = {}, { prev = null, allocated = null } = {}) {
      this.prev = prev;
      this.next = null;
      this.length = allocated ?? 1;
      this.buffer = Buffer.isBuffer(data) ? data : null;
    }

    static toAlloc = () => 1;

    merge(data) {
      this.buffer[0] = data.beat ?? 0;
    }

    defaults() {}

    nextProto() {
      return null;
    }

    toObject() {
      return { beat: this.buffer[0] };
    }
  }

  otw.registerLayer(Heartbeat);

  const { system } = fakeSystem();
  const resolved = await otw({ system }).packet().ipv4({ dst: '8.8.8.8' }).heartbeat({ beat: 7 });
  const direct = new Packet({ iface: { linktype: 1 } }).ethernet({}).heartbeat({ beat: 9 });

  assert.equal(resolved.toObject().layers.Heartbeat.beat, 7);
  assert.equal(direct.buffer[14], 9);
});

test('an unknown neighbour is resolved by the kernel and then read back', async () => {
  const { system, calls } = fakeSystem();
  system.discoveredAfterProvoking['192.168.1.77'] = { ipAddr: '192.168.1.77', hwAddr: 'aa:aa:aa:aa:aa:77' };

  const pkt = await otw({ system }).packet().ipv4({ dst: '192.168.1.77' }).udp({ src: 1, dst: 2 });

  assert.equal(pkt.layers.Ethernet.dst, 'aa:aa:aa:aa:aa:77');
  assert.deepEqual(calls.provoked, ['192.168.1.77 on en0']);
});

test('known neighbours are not provoked', async () => {
  const { system, calls } = fakeSystem();
  await otw({ system }).packet().ipv4({ dst: NEIGHBOUR });

  assert.deepEqual(calls.provoked, []);
});

test('the link layer follows the kind of interface', async () => {
  const { system } = fakeSystem();
  const wire = otw({ system });

  const tunnelled = await wire.packet().ipv4({ dst: '10.8.0.9' }).udp({ src: 1, dst: 2 });
  assert.deepEqual(Object.keys(tunnelled.layers), ['Loopback', 'IPv4', 'UDP']);
  assert.equal(tunnelled.layers.Loopback.family, 2);
  assert.equal(tunnelled.layers.IPv4.src, '10.8.0.2');
  assert.equal(tunnelled.buffer.readUInt32LE(0), 2);

  const local = await wire.packet().ipv4({ dst: '127.0.0.1' }).udp({ src: 1, dst: 2 });
  assert.deepEqual(Object.keys(local.layers), ['Loopback', 'IPv4', 'UDP']);

  const reparsed = new Packet({ buffer: local.buffer, iface: local.iface });
  assert.deepEqual(Object.keys(reparsed.layers), ['Loopback', 'IPv4', 'UDP']);

  const onLinux = otw({ system: { ...system, platform: 'linux' } });

  const linuxTunnel = await onLinux.packet().ipv4({ dst: '10.8.0.9' }).udp({ src: 1, dst: 2 });
  assert.deepEqual(Object.keys(linuxTunnel.layers), ['IPv4', 'UDP']);

  const linuxLoopback = await onLinux.packet().ipv4({ dst: '127.0.0.1' }).udp({ src: 1, dst: 2 });
  assert.deepEqual(Object.keys(linuxLoopback.layers), ['Ethernet', 'IPv4', 'UDP']);
  assert.equal(linuxLoopback.layers.Ethernet.dst, '00:00:00:00:00:00');
});

test('IPv6 destinations', async () => {
  const { system } = fakeSystem();
  system.getRoutingTable = async () => ({
    en0: [
      { destination: 'default', gateway: 'fe80::aaaa%en0', prefixLength: 0, family: 'AF_INET6', flags: ['U', 'G'], metric: 0 },
    ],
  });

  const wire = otw({ system });

  const routed = await wire.packet().ipv6({ dst: '2001:db8::1' }).udp({ src: 1, dst: 2 });
  assert.deepEqual(Object.keys(routed.layers), ['Ethernet', 'IPv6', 'UDP']);
  assert.equal(routed.layers.Ethernet.dst, 'aa:aa:aa:aa:aa:06');
  assert.equal(routed.layers.IPv6.src, 'fe80::1');

  const multicast = await wire.packet().ipv6({ dst: 'ff02::fb' }).udp({ src: 5353, dst: 5353 });
  assert.equal(multicast.layers.Ethernet.dst, '33:33:00:00:00:fb');
});
