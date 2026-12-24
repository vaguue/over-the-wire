import { strict as assert } from 'node:assert';
import test from 'node:test';
import { Duplex, PassThrough, Readable } from 'node:stream';
import { inspect } from 'node:util';
import { once } from 'node:events';

import otw, { Packet, Topology, topology, LinkLayerType, arp, dhcp, dns, mdns, nbns, ssdp, llmnr, BluetoothWire } from '#lib/index';
import { discovery, Run } from 'over-the-wire/scripts';
import { options as discoveryOptions } from '#lib/scripts/discovery';

const ETHERNET = { linktype: 1, name: 'en0' };
const H4 = { linktype: LinkLayerType.LINKTYPE_BLUETOOTH_HCI_H4, name: 'hci0' };

const LAPTOP = { mac: '5c:e9:1e:9d:fc:40', address: '192.168.1.36' };
const ROUTER = { mac: '84:aa:9c:af:3f:71', address: '192.168.1.1' };
const PRINTER = { mac: '00:1b:a9:11:22:33', address: '192.168.1.50' };
const TV = { mac: '38:8c:ef:33:e2:be', address: '192.168.1.226' };
const DESKTOP = { mac: 'aa:bb:cc:00:11:22', address: '192.168.1.30' };

const hex = (text) => {
  return Buffer.from(text.replace(/\s+/g, ''), 'hex');
};

const seen = (built) => {
  return new Packet({ buffer: built.buffer, iface: ETHERNET });
};

const frame = (from, to) => {
  return new Packet({ iface: ETHERNET }).ethernet({ src: from.mac, dst: to.mac });
};

const toTheInternet = (host, remote) => {
  return seen(frame(host, ROUTER).ipv4({ src: host.address, dst: remote }).tcp({ src: 50000, dst: 443, flags: { syn: 1 } }));
};

const fromTheInternet = (host, remote) => {
  return seen(frame(ROUTER, host).ipv4({ src: remote, dst: host.address }).tcp({ src: 443, dst: 50000, flags: { syn: 1, ack: 1 } }));
};

const REMOTES = ['140.82.121.4', '1.1.1.1', '8.8.8.8', '9.9.9.9', '52.97.117.2', '213.4.153.207'];

const homeNetwork = () => {
  const everybody = { mac: 'ff:ff:ff:ff:ff:ff' };
  const multicast = { mac: '01:00:5e:00:00:fb' };
  const packets = [];

  packets.push(seen(frame(LAPTOP, everybody).arp({ opcode: arp.WHO_HAS, hardwareSrc: LAPTOP.mac, protocolSrc: LAPTOP.address, protocolDst: ROUTER.address })));
  packets.push(seen(frame(ROUTER, LAPTOP).arp({ opcode: arp.IS_AT, hardwareSrc: ROUTER.mac, protocolSrc: ROUTER.address, hardwareDst: LAPTOP.mac, protocolDst: LAPTOP.address })));

  for (const remote of REMOTES) {
    packets.push(toTheInternet(LAPTOP, remote), fromTheInternet(LAPTOP, remote));
  }

  packets.push(seen(frame(LAPTOP, PRINTER).ipv4({ src: LAPTOP.address, dst: PRINTER.address }).tcp({ src: 50001, dst: 631, flags: { syn: 1 } })));
  packets.push(seen(frame(PRINTER, LAPTOP).ipv4({ src: PRINTER.address, dst: LAPTOP.address }).tcp({ src: 631, dst: 50001, flags: { syn: 1, ack: 1 } })));

  packets.push(seen(frame(PRINTER, multicast).ipv4({ src: PRINTER.address, dst: mdns.ADDRESS_IPV4 }).udp({ src: mdns.PORT, dst: mdns.PORT }).mdns({
    qr: 1,
    answers: [
      { name: '_ipp._tcp.local', type: dns.TYPE_PTR, rdata: 'Office Printer._ipp._tcp.local' },
      { name: 'Office Printer._ipp._tcp.local', type: dns.TYPE_SRV, rdata: { priority: 0, weight: 0, port: 631, target: 'printer.local' } },
      { name: 'Office Printer._ipp._tcp.local', type: dns.TYPE_TXT, rdata: ['ty=LaserJet 400', 'rp=ipp/print'] },
      { name: 'printer.local', type: dns.TYPE_A, rdata: PRINTER.address },
    ],
  })));

  packets.push(seen(frame(TV, multicast).ipv4({ src: TV.address, dst: mdns.ADDRESS_IPV4 }).udp({ src: mdns.PORT, dst: mdns.PORT }).mdns({
    qr: 1,
    answers: [
      { name: '_services._dns-sd._udp.local', type: dns.TYPE_PTR, rdata: '_airplay._tcp.local' },
      { name: 'Living Room._airplay._tcp.local', type: dns.TYPE_TXT, rdata: ['fn=Living Room TV', 'model=QN7XF'] },
    ],
  })));

  packets.push(seen(frame(LAPTOP, everybody).ipv4({ src: '0.0.0.0', dst: '255.255.255.255' }).udp({ src: 68, dst: 67 }).dhcp({
    clientHardwareAddress: LAPTOP.mac,
    options: [{ type: dhcp.OPTION_HOST_NAME, value: Buffer.from('work-laptop') }],
  })));

  return packets;
};

const deviceAt = (picture, hardwareAddress) => {
  return picture.devices.find(device => device.hardwareAddress === hardwareAddress);
};

test('who is on a network: hosts by hardware address, the router by what it forwards, names and services by what they announce', () => {
  const network = topology();

  for (const packet of homeNetwork()) {
    network.observe(packet);
  }

  const picture = network.picture();
  const laptop = deviceAt(picture, LAPTOP.mac);
  const router = deviceAt(picture, ROUTER.mac);
  const printer = deviceAt(picture, PRINTER.mac);
  const tv = deviceAt(picture, TV.mac);

  assert.equal(router.kind, 'router');
  assert.deepEqual(router.addresses, [ROUTER.address]);
  assert.equal(router.reachedThroughIt, REMOTES.length);

  assert.equal(laptop.kind, 'computer');
  assert.deepEqual(laptop.addresses, [LAPTOP.address]);
  assert.deepEqual(laptop.names, ['work-laptop']);

  assert.equal(printer.kind, 'printer');
  assert.deepEqual(printer.names, ['printer']);
  assert.deepEqual(printer.openPorts, ['tcp/631']);
  assert.deepEqual(printer.services, [{ type: '_ipp._tcp', instances: ['Office Printer'], port: 631, target: 'printer', text: ['ty=LaserJet 400', 'rp=ipp/print'] }]);
  assert.equal(printer.details.model, 'LaserJet 400');

  assert.equal(tv.kind, 'media');
  assert.deepEqual(tv.names, ['Living Room TV']);

  assert.deepEqual(router.openPorts, []);
  assert.equal(picture.devices.filter(({ kind }) => kind === 'cloud').length, 1);
  assert.equal(picture.devices.some(({ hardwareAddress }) => hardwareAddress === 'ff:ff:ff:ff:ff:ff'), false);

  const toRouter = picture.links.find(({ from, to }) => [from, to].includes(laptop.id) && [from, to].includes(router.id));
  const toPrinter = picture.links.find(({ from, to }) => [from, to].includes(laptop.id) && [from, to].includes(printer.id));

  assert.equal(toRouter.kind, 'factual');
  assert.equal(toRouter.evidence, 'traffic');
  assert.equal(toRouter.label, LAPTOP.address);
  assert.equal(toRouter.packets, REMOTES.length * 2 + 1);
  assert.equal(toPrinter.packets, 2);
  assert.equal(picture.links.filter(({ evidence }) => evidence === 'forwarding').length, 1);
});

const ADVERTISING_REPORT = hex(`
  04 3e 1b
  02 01
  00 00 66 55 44 33 22 11
  0f 02 01 06 07 09 53 65 6e 73 6f 72 03 03 0f 18
  c4
`);

const CONNECTED = hex('04 3e 13 01 00 40 00 00 00 66 55 44 33 22 11 18 00 00 00 48 00 00');
const DISCONNECTED = hex('04 05 04 00 40 00 13');
const PRIMARY_SERVICES = hex('02 40 20 0c 00 08 00 04 00 11 06 01 00 05 00 0a 18');
const DATA_ON_AN_OLDER_LINK = hex('02 41 20 0a 00 06 00 04 00 12 25 00 01 02 03');

const heard = (buffer) => {
  return new Packet({ buffer, iface: H4 });
};

test('who is around on Bluetooth: every advertiser with what it advertises, and every connection', () => {
  const air = topology();

  for (const buffer of [ADVERTISING_REPORT, CONNECTED, PRIMARY_SERVICES, DATA_ON_AN_OLDER_LINK]) {
    air.observe(heard(buffer));
  }

  const picture = air.picture();
  const adapter = picture.devices.find(({ kind }) => kind === 'adapter');
  const sensor = picture.devices.find(({ hardwareAddress }) => hardwareAddress === '11:22:33:44:55:66');
  const unknown = picture.devices.find(({ names }) => names.includes('handle 0x0041'));

  assert.deepEqual(adapter.names, ['hci0']);
  assert.deepEqual(sensor.names, ['Sensor']);
  assert.equal(sensor.signal, -60);
  assert.deepEqual(sensor.services.map(({ type }) => type), ['Battery (180f)', 'Device Information (180a)']);
  assert.notEqual(unknown, undefined);

  const kinds = picture.links.map(({ kind, evidence, to, label }) => `${kind} ${evidence} ${to} ${label}`);

  assert.deepEqual(kinds, [
    'factual advertisement bluetooth 11:22:33:44:55:66 -60 dBm',
    'factual connection bluetooth 11:22:33:44:55:66 handle 0x0040',
    'factual connection bluetooth handle hci0 65 handle 0x0041',
  ]);

  air.observe(heard(DISCONNECTED));

  assert.equal(air.picture().links[1].label, 'handle 0x0040 closed');
  assert.equal(air.picture().links[1].open, false);
});

test('the picture is drawn as a graph: icons with the name and the address under them, lines, then every detail as text', () => {
  const network = topology();

  for (const packet of homeNetwork()) {
    network.observe(packet);
  }

  const drawn = network.render({ columns: 100 });
  const lines = drawn.split('\n');

  assert.equal(lines[0], 'Network');
  assert.ok(lines.every(line => line.length <= 100));
  assert.ok(!drawn.includes('\x1b['));
  assert.ok(drawn.includes('│■■ ┃┃┃┃│'));
  assert.ok(drawn.includes('work-laptop'));
  assert.ok(drawn.includes('6 addresses beyond'));
  assert.match(drawn, /[⠁-⣿]/);
  assert.equal(network.render({ columns: 100, details: false }).split('\n').filter(line => line.includes(LAPTOP.address)).length, 1);
  assert.ok(drawn.includes('  service  _ipp._tcp  port 631  host printer  "Office Printer"  ty=LaserJet 400 rp=ipp/print'));
  assert.ok(drawn.includes('  open ports  tcp/631'));

  const painted = network.render({ columns: 100, color: true });

  assert.ok(painted.includes('\x1b[31m'));
  assert.ok(!network.render({ columns: 100, details: false }).includes('open ports'));
  assert.ok(!network.render({ columns: 10 }).includes('┌'));
  assert.match(topology().render(), /Nothing was seen yet/);
});

test('without a router the most linked device is the centre, and an address of a group is nobody\'s address', () => {
  const SPEAKER = { mac: '00:1b:a9:44:55:66', address: '192.168.1.60' };
  const SSDP_GROUP = '239.255.255.250';
  const network = topology();

  const searching = (from, to) => {
    return seen(frame(from, to).ipv4({ src: from.address, dst: SSDP_GROUP }).udp({ src: 50000, dst: 1900 }).payload({ data: Buffer.from('M-SEARCH') }));
  };

  const talking = (from, to) => {
    return seen(frame(from, to).ipv4({ src: from.address, dst: to.address }).udp({ src: 50000, dst: 50001 }).payload({ data: Buffer.from('hello') }));
  };

  for (const packet of [searching(TV, LAPTOP), searching(SPEAKER, LAPTOP), searching(TV, SPEAKER), talking(LAPTOP, TV), talking(PRINTER, TV), talking(PRINTER, SPEAKER), talking(LAPTOP, PRINTER)]) {
    network.observe(packet);
  }

  const { devices, links } = network.picture();

  assert.ok(devices.every(({ addresses }) => !addresses.includes(SSDP_GROUP)));
  assert.ok(links.every(({ label }) => label !== SSDP_GROUP));
  assert.deepEqual(devices.flatMap(({ addresses }) => addresses).sort(), [LAPTOP.address, PRINTER.address, SPEAKER.address, TV.address].sort());

  const graph = network.render({ columns: 100, details: false }).split('\n');
  const screens = graph.filter(line => line.includes('│░░░░░░░│'));
  const addressesOnALine = line => line.match(/\d+\.\d+\.\d+\.\d+/g) ?? [];

  assert.equal(screens.length, 2);
  assert.equal(screens.flatMap(line => line.match(/│░░░░░░░│/g)).length, 4);
  assert.ok(screens.every(line => addressesOnALine(line).length === 0));
  assert.equal(graph.flatMap(addressesOnALine).length, 4);
  assert.ok(graph.every(line => !/\d\.\d+\.\d+\.\d+\d\.\d+\.\d+\.\d+\.\d/.test(line)));
});

test('a host that never exchanges a frame with the router is still tied to it, by what it says or by being heard', () => {
  const everybody = { mac: 'ff:ff:ff:ff:ff:ff' };
  const CAMERA = { mac: '9c:8e:cd:11:22:33', address: '192.168.1.77' };
  const network = topology();

  for (const packet of homeNetwork()) {
    network.observe(packet);
  }

  network.observe(seen(frame(TV, everybody).arp({ opcode: arp.WHO_HAS, hardwareSrc: TV.mac, protocolSrc: TV.address, protocolDst: ROUTER.address })));
  network.observe(seen(frame(CAMERA, everybody).arp({ opcode: arp.WHO_HAS, hardwareSrc: CAMERA.mac, protocolSrc: CAMERA.address, protocolDst: '192.168.1.200' })));

  const picture = network.picture();
  const router = deviceAt(picture, ROUTER.mac);
  const linkOf = host => picture.links.filter(({ from, to }) => from === router.id && to === deviceAt(picture, host.mac).id);

  assert.equal(router.kind, 'router');
  assert.deepEqual(linkOf(TV).map(({ kind, evidence }) => `${kind} ${evidence}`), ['inferred arp']);
  assert.deepEqual(linkOf(CAMERA).map(({ kind, evidence, label }) => `${kind} ${evidence} ${label}`), [`inferred heard ${CAMERA.address}`]);
  assert.equal(picture.links.filter(({ kind, to }) => kind !== 'factual' && to === deviceAt(picture, LAPTOP.mac).id).length, 0);
  assert.deepEqual([...new Set(picture.links.map(({ kind }) => kind))].sort(), ['factual', 'inferred']);

  const drawing = network.render({ columns: 100 });

  assert.match(drawing, /^⠤⠤⠤⠤ factual   ⠄⠠ ⠄ inferred$/m);
});

test('a topology is a stream to pipe a capture into, and is computed from a capture file or any list of packets', async () => {
  const piped = topology();

  await new Promise((resolve) => {
    Readable.from(homeNetwork()).pipe(piped).on('finish', resolve);
  });

  assert.equal(piped.packets, homeNetwork().length);
  assert.equal(deviceAt(piped.picture(), ROUTER.mac).kind, 'router');

  const fromList = await topology.of(homeNetwork());
  assert.deepEqual(fromList.picture(), piped.picture());

  const fromFile = await topology.of('misc/traceroute/traceroute.pcapng');
  const picture = fromFile.picture();

  assert.equal(fromFile.packets, 5006);
  assert.equal(fromFile.unreadable, 0);
  assert.equal(deviceAt(picture, '70:0b:01:41:6b:45').kind, 'router');
  assert.deepEqual(deviceAt(picture, '70:0b:01:41:6b:45').addresses, ['192.168.1.1']);
  assert.equal(deviceAt(picture, '38:8c:ef:33:e2:be').kind, 'media');
  assert.equal(deviceAt(picture, '38:8c:ef:33:e2:be').names[0], '55" Neo QLED');
  assert.ok(fromFile instanceof Topology);

  const output = new PassThrough();
  const shown = [];
  output.columns = 90;
  output.on('data', chunk => shown.push(chunk.toString()));
  fromFile.display({ output });

  assert.ok(shown.join('').startsWith('Network\n'));
  assert.ok(!shown.join('').includes('\x1b['));
});

test('a wire remembers what its captures see only when asked to', async () => {
  const devices = [];
  const system = {
    platform: 'darwin',
    openDevice(options) {
      const device = new PassThrough({ objectMode: true });
      device.options = options;
      devices.push(device);
      return device;
    },
  };

  const forgetful = otw({ iface: 'en0', system });

  assert.equal(forgetful.topology, null);
  assert.throws(() => forgetful.display(), { code: 'ENOTOPOLOGY', message: /otw\(\{ topology: true \}\)/ });

  const wire = otw({ iface: 'en0', topology: true, system });
  const capture = await wire.capture();
  const received = [];

  for (const packet of homeNetwork()) {
    capture.push(packet);
  }

  assert.equal(wire.topology.packets, homeNetwork().length);
  assert.equal(capture.readableFlowing, null);

  const second = await wire.capture();
  second.push(homeNetwork()[0]);

  assert.equal(wire.topology.packets, homeNetwork().length);

  capture.on('data', packet => received.push(packet));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(received.length, homeNetwork().length);

  const output = new PassThrough();
  const shown = [];
  output.columns = 100;
  output.on('data', chunk => shown.push(chunk.toString()));
  wire.display({ output });

  assert.ok(shown.join('').includes('work-laptop'));
  assert.ok(new BluetoothWire({ iface: 'hci0', topology: true }).topology instanceof Topology);
});

test('a packet printed with colours paints each protocol by its level, and is plain without them', () => {
  const packet = seen(frame(LAPTOP, ROUTER).ipv4({ src: LAPTOP.address, dst: '8.8.8.8' }).udp({ src: 5000 }).dns({ questions: [{ name: 'example.com', type: dns.TYPE_A }] }));
  const plain = inspect(packet);
  const painted = inspect(packet, { colors: true });

  assert.equal(plain, `<Packet en0 | ${packet.buffer.length} bytes | Ethernet ${LAPTOP.mac} > ${ROUTER.mac} / IPv4 ${LAPTOP.address} > 8.8.8.8 / UDP 5000 > 53 / DNS>`);
  assert.equal(painted.replace(/\x1b\[\d+m/g, ''), plain);
  assert.ok(painted.includes('\x1b[1m\x1b[34mEthernet'));
  assert.ok(painted.includes('\x1b[1m\x1b[36mIPv4'));
  assert.ok(painted.includes('\x1b[1m\x1b[33mUDP'));
  assert.ok(painted.includes('\x1b[1m\x1b[31mDNS'));
  assert.equal(packet.summary(), `Ethernet ${LAPTOP.mac} > ${ROUTER.mac} / IPv4 ${LAPTOP.address} > 8.8.8.8 / UDP 5000 > 53 / DNS`);
});

const networkWithAPrinter = () => {
  const devices = [];
  const multicast = { mac: '01:00:5e:00:00:fb' };

  const answering = (records) => {
    return seen(frame(PRINTER, multicast).ipv4({ src: PRINTER.address, dst: mdns.ADDRESS_IPV4 }).udp({ src: mdns.PORT, dst: mdns.PORT }).mdns({ qr: 1, answers: records }));
  };

  const ANSWERS = {
    [`${dns.TYPE_PTR} ${mdns.ALL_SERVICES}`]: [{ name: mdns.ALL_SERVICES, type: dns.TYPE_PTR, rdata: '_ipp._tcp.local' }],
    [`${dns.TYPE_PTR} _ipp._tcp.local`]: [{ name: '_ipp._tcp.local', type: dns.TYPE_PTR, rdata: 'Office Printer._ipp._tcp.local' }],
    [`${dns.TYPE_SRV} Office Printer._ipp._tcp.local`]: [{ name: 'Office Printer._ipp._tcp.local', type: dns.TYPE_SRV, rdata: { priority: 0, weight: 0, port: 631, target: 'printer.local' } }],
    [`${dns.TYPE_TXT} Office Printer._ipp._tcp.local`]: [{ name: 'Office Printer._ipp._tcp.local', type: dns.TYPE_TXT, rdata: ['ty=LaserJet 400'] }],
    [`${dns.TYPE_A} printer.local`]: [{ name: 'printer.local', type: dns.TYPE_A, rdata: PRINTER.address }],
  };

  class DeviceOnThatNetwork extends Duplex {
    constructor(options) {
      super({ objectMode: true });
      this.options = options;
      this.questions = [];
    }

    _read() {}

    _write(query, encoding, written) {
      const message = seen(query).layers.MDNS;

      if (message === undefined) {
        written();
        return;
      }

      const [question] = message.questions;
      const records = ANSWERS[`${question.type} ${question.name}`];

      this.questions.push(`${question.type} ${question.name}`);

      if (records !== undefined) {
        this.push(answering(records));
      }

      written();
    }
  }

  const system = {
    platform: 'darwin',
    async getRoutingTable() {
      return { en0: [{ destination: 'default', gateway: ROUTER.address, prefixLength: 0, family: 'AF_INET', flags: ['U', 'G'], metric: 0 }] };
    },
    async getArpTable() {
      return { en0: [{ ipAddr: ROUTER.address, hwAddr: ROUTER.mac }] };
    },
    networkInterfaces() {
      return { en0: [{ address: LAPTOP.address, family: 'IPv4', mac: LAPTOP.mac, internal: false }] };
    },
    async provokeNeighbourDiscovery() {},
    openDevice(options) {
      const device = new DeviceOnThatNetwork(options);
      devices.push(device);
      return device;
    },
  };

  return { devices, system };
};

test('discovery is a script: it asks the network over Multicast DNS for the types of service, then the instances, then where each one is', async () => {
  const { devices, system } = networkWithAPrinter();
  const wire = otw({ topology: true, system });
  const answers = [];

  const running = discovery(wire, { timeout: 100, over: 'mdns' });

  for (const [event, fields] of Object.entries(discoveryOptions.events)) {
    running.on(event, (message) => {
      assert.deepEqual(Object.keys(message).sort(), ['event', ...fields].sort());
    });
  }

  running.on('answer', ({ record }) => {
    answers.push(`${record.type} ${record.name}`);
  });

  assert.ok(running instanceof Run);
  assert.equal(inspect(running), '<Run discovery | running>');

  const [{ topology: discovered, asked, answered }] = await once(running, 'done');
  await once(running, 'end');
  const [device] = devices;

  assert.equal(inspect(running), '<Run discovery | ended>');
  assert.equal(discovered, wire.topology);
  assert.deepEqual(device.options, { iface: 'en0', filter: 'udp and udp port 5353' });
  assert.equal(device.destroyed, true);

  assert.deepEqual(device.questions, [
    `${dns.TYPE_PTR} ${mdns.ALL_SERVICES}`,
    `${dns.TYPE_PTR} _ipp._tcp.local`,
    `${dns.TYPE_SRV} Office Printer._ipp._tcp.local`,
    `${dns.TYPE_TXT} Office Printer._ipp._tcp.local`,
    `${dns.TYPE_A} printer.local`,
    `${dns.TYPE_AAAA} printer.local`,
  ]);

  assert.equal(asked, 6);
  assert.equal(answered, 5);
  assert.equal(answers.length, 5);
  assert.ok(answers.includes(`${dns.TYPE_SRV} Office Printer._ipp._tcp.local`));

  const printer = deviceAt(wire.topology.picture(), PRINTER.mac);

  assert.equal(printer.kind, 'printer');
  assert.deepEqual(printer.names, ['printer']);
  assert.deepEqual(printer.addresses, [PRINTER.address]);
  assert.deepEqual(printer.services, [{ type: '_ipp._tcp', instances: ['Office Printer'], port: 631, target: 'printer', text: ['ty=LaserJet 400'] }]);
  assert.equal(printer.details.model, 'LaserJet 400');

  const apart = topology();
  await once(discovery(otw({ system }), { topology: apart, timeout: 100 }), 'end');

  assert.equal(deviceAt(apart.picture(), PRINTER.mac).kind, 'printer');

  const [ownPicture] = await once(discovery(otw({ system }), { timeout: 100 }), 'done');

  assert.equal(deviceAt(ownPicture.topology.picture(), PRINTER.mac).kind, 'printer');
});

test('a script that is stopped lets go of what it holds, and a failure reaches whoever listens', async () => {
  const { devices, system } = networkWithAPrinter();
  const stopped = discovery(otw({ system }), { timeout: 60000 });

  stopped.once('question', () => {
    stopped.stop();
  });

  await once(stopped, 'end');
  await stopped.stop();

  assert.equal(devices[0].destroyed, true);
  assert.equal(inspect(stopped), '<Run discovery | stopped>');

  const withoutInterface = {
    openDevice() {
      throw Object.assign(new Error('No such device'), { code: 'ENODEV' });
    },
  };

  const failing = discovery(otw({ system: { ...system, ...withoutInterface } }), { timeout: 100 });
  const [heard] = await once(failing, 'error');

  assert.equal(heard.code, 'ENODEV');
});

const networkWithWindowsAndATelevision = () => {
  const devices = [];
  const RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1';
  const DESCRIPTION = `http://${TV.address}:9197/dmr`;

  const STATUS = {
    names: [
      { name: 'DESKTOP-1', suffix: nbns.SUFFIX_WORKSTATION },
      { name: 'WORKGROUP', suffix: nbns.SUFFIX_WORKSTATION, group: true },
      { name: 'DESKTOP-1', suffix: nbns.SUFFIX_FILE_SERVER },
    ],
    hardwareAddress: DESKTOP.mac,
  };

  const answerOf = (host, asker) => {
    return frame(host, LAPTOP).ipv4({ src: host.address, dst: LAPTOP.address }).udp({ src: asker.dst, dst: asker.src });
  };

  class DeviceOnThatNetwork extends Duplex {
    constructor(options) {
      super({ objectMode: true });
      this.options = options;
    }

    _read() {}

    _write(query, encoding, written) {
      const { IPv4: network, UDP: datagram, NBNS: status, SSDP: search, LLMNR: lookup } = seen(query).layers;

      if (status !== undefined && network.dst === DESKTOP.address) {
        this.push(seen(answerOf(DESKTOP, datagram).nbns({ id: status.id, qr: 1, answers: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT, rdata: STATUS }] })));
      }

      if (search !== undefined && search.headers.st === ssdp.SEARCH_ALL) {
        this.push(seen(answerOf(TV, datagram).ssdp({ status: ssdp.STATUS_OK, headers: { st: RENDERER, usn: `uuid:1::${RENDERER}`, location: DESCRIPTION, server: 'SHP, UPnP/1.0' } })));
      }

      if (lookup !== undefined && lookup.questions[0].name === `30.1.168.192.in-addr.arpa`) {
        this.push(seen(answerOf(DESKTOP, datagram).llmnr({ id: lookup.id, qr: 1, questions: lookup.questions, answers: [{ name: lookup.questions[0].name, type: llmnr.TYPE_PTR, rdata: 'desktop-1' }] })));
      }

      written();
    }
  }

  const system = {
    platform: 'darwin',
    async getRoutingTable() {
      return { en0: [{ destination: 'default', gateway: ROUTER.address, prefixLength: 0, family: 'AF_INET', flags: ['U', 'G'], metric: 0 }] };
    },
    async getArpTable() {
      return {
        en0: [
          { ipAddr: ROUTER.address, hwAddr: ROUTER.mac },
          { ipAddr: DESKTOP.address, hwAddr: DESKTOP.mac },
          { ipAddr: '224.0.0.251', hwAddr: '01:00:5e:00:00:fb' },
          { ipAddr: '192.168.1.99', hwAddr: '(incomplete)' },
        ],
      };
    },
    networkInterfaces() {
      return { en0: [{ address: LAPTOP.address, family: 'IPv4', mac: LAPTOP.mac, internal: false }] };
    },
    async provokeNeighbourDiscovery() {},
    openDevice(options) {
      const device = new DeviceOnThatNetwork(options);
      devices.push(device);
      return device;
    },
  };

  return { devices, system, DESCRIPTION };
};

test('discovery asks over NetBIOS, SSDP and LLMNR too: every neighbour for its names, the link for its UPnP devices', async () => {
  const { devices, system, DESCRIPTION } = networkWithWindowsAndATelevision();
  const wire = otw({ topology: true, system });
  const questions = [];
  const answers = [];

  const running = discovery(wire, { timeout: 100, over: ['netbios', 'ssdp', 'llmnr'] });

  for (const [event, fields] of Object.entries(discoveryOptions.events)) {
    running.on(event, (message) => {
      assert.deepEqual(Object.keys(message).sort(), ['event', ...fields].sort());
    });
  }

  running.on('question', ({ protocol, to, name }) => {
    questions.push(`${protocol} ${to} ${name}`);
  });

  running.on('answer', ({ protocol, from }) => {
    answers.push(`${protocol} ${from}`);
  });

  const [{ asked, answered }] = await once(running, 'done');
  await once(running, 'end');

  assert.equal(devices[0].options.filter, '((((udp and udp port 137) or (udp and udp port 1900))) or (udp and udp port 5355))');

  assert.deepEqual(questions.sort(), [
    `llmnr ${llmnr.ADDRESS_IPV4} 1.1.168.192.in-addr.arpa`,
    `llmnr ${llmnr.ADDRESS_IPV4} 226.1.168.192.in-addr.arpa`,
    `llmnr ${llmnr.ADDRESS_IPV4} 30.1.168.192.in-addr.arpa`,
    `netbios ${ROUTER.address} *`,
    `netbios ${TV.address} *`,
    `netbios ${DESKTOP.address} *`,
    `ssdp ${ssdp.ADDRESS_IPV4} ${ssdp.SEARCH_ALL}`,
  ].sort());

  assert.deepEqual(answers.sort(), [`llmnr ${DESKTOP.address}`, `netbios ${DESKTOP.address}`, `ssdp ${TV.address}`]);
  assert.equal(asked, 7);
  assert.equal(answered, 3);

  const picture = wire.topology.picture();
  const desktop = deviceAt(picture, DESKTOP.mac);
  const television = deviceAt(picture, TV.mac);

  assert.deepEqual(desktop.names, ['DESKTOP-1']);
  assert.deepEqual(desktop.addresses, [DESKTOP.address]);
  assert.deepEqual(desktop.roles, ['file server']);
  assert.equal(desktop.details.workgroup, 'WORKGROUP');
  assert.deepEqual(desktop.said, { netbios: ['DESKTOP-1<00>', 'WORKGROUP<00> group', 'DESKTOP-1<20>'], llmnr: ['desktop-1'] });

  assert.equal(television.kind, 'media');
  assert.deepEqual(television.addresses, [TV.address]);
  assert.deepEqual(television.said, { ssdp: ['MediaRenderer', 'server SHP, UPnP/1.0', `description ${DESCRIPTION}`] });

  const listed = wire.topology.render({ columns: 100 });

  assert.ok(listed.includes('  netbios  DESKTOP-1<00>, WORKGROUP<00> group, DESKTOP-1<20>'));
  assert.ok(listed.includes('  llmnr  desktop-1'));
  assert.ok(listed.includes(`  ssdp  MediaRenderer, server SHP, UPnP/1.0, description ${DESCRIPTION}`));

  const [refused] = await once(discovery(otw({ system }), { over: 'mdns,bonjour' }), 'error');

  assert.equal(refused.code, 'EARGUMENT');
  assert.equal(refused.message, 'discovery asks over mdns, netbios, ssdp, llmnr: bonjour is not one of them');
});

test('an answer is the word of the one who sent it: a node status that names another hardware address, and anything a router carries, tell nothing', () => {
  const network = topology();
  const elsewhere = { mac: ROUTER.mac, address: '10.0.0.7' };

  for (const remote of REMOTES) {
    network.observe(fromTheInternet(LAPTOP, remote));
  }

  network.observe(seen(frame(elsewhere, LAPTOP).ipv4({ src: elsewhere.address, dst: LAPTOP.address }).udp({ src: llmnr.PORT, dst: 50000 }).llmnr({
    qr: 1,
    answers: [{ name: 'far-away', type: llmnr.TYPE_A, rdata: elsewhere.address }],
  })));

  network.observe(seen(frame(PRINTER, LAPTOP).ipv4({ src: PRINTER.address, dst: LAPTOP.address }).udp({ src: nbns.PORT, dst: 50000 }).nbns({
    qr: 1,
    answers: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT, rdata: { names: [{ name: 'SOMEBODY-ELSE', suffix: nbns.SUFFIX_WORKSTATION }], hardwareAddress: DESKTOP.mac } }],
  })));

  network.observe(seen(frame(TV, LAPTOP).ipv4({ src: TV.address, dst: LAPTOP.address }).udp({ src: nbns.PORT, dst: 50000 }).nbns({
    qr: 1,
    answers: [{ name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT, rdata: { names: [{ name: 'SAMBA', suffix: nbns.SUFFIX_WORKSTATION }] } }],
  })));

  const picture = network.picture();

  assert.deepEqual(deviceAt(picture, ROUTER.mac).names, []);
  assert.deepEqual(deviceAt(picture, ROUTER.mac).said, {});
  assert.deepEqual(deviceAt(picture, PRINTER.mac).names, []);
  assert.deepEqual(deviceAt(picture, TV.mac).names, ['SAMBA']);
});
