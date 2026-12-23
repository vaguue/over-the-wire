import { strict as assert } from 'node:assert';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Duplex } from 'node:stream';
import { once } from 'node:events';

import otw, { Packet, Wire, arp, icmp, dns } from '#lib/index';
import { openSession } from '#lib/cli/session';
import { runFile } from '#lib/cli/run';
import { isAvailable, unsupportedReason } from '#lib/scripts/support';
import { options as pingOptions } from '#lib/scripts/ping';
import { installExpect } from '#lib/expect';
import { run, Run, arping, arpScan, ping, traceroute, synScan, dig } from 'over-the-wire/scripts';
import { active as activeRuns } from '#lib/scripts/runtime';
import { usageOf } from '#lib/scripts/arguments';
import { catalogue } from '#lib/scripts/catalogue';

const ETHERNET = { linktype: 1, name: 'en0' };

const US = { mac: 'bb:bb:bb:bb:bb:10', address: '192.168.1.10' };
const ROUTER = { mac: 'aa:aa:aa:aa:aa:01', address: '192.168.1.1' };
const NEIGHBOUR = { mac: 'aa:aa:aa:aa:aa:50', address: '192.168.1.50' };
const FAR_HOST = '8.8.8.8';
const HOPS_TO_FAR_HOST = ['192.168.1.1', '10.20.0.1'];
const OPEN_PORT = 22;
const CLOSED_PORT = 80;
const SILENT_PORT = 443;
const RESOLVED = ['93.184.216.34', '93.184.216.35'];

const seen = (built) => {
  return new Packet({ buffer: built.buffer, iface: ETHERNET });
};

const fromRouter = () => {
  return new Packet({ iface: ETHERNET }).ethernet({ src: ROUTER.mac, dst: US.mac });
};

const answerToArp = ({ ARP: request }) => {
  const owner = [ROUTER, NEIGHBOUR].find(({ address }) => address === request.protocolDst);

  if (request.opcode !== arp.WHO_HAS || owner === undefined) {
    return null;
  }

  return new Packet({ iface: ETHERNET })
    .ethernet({ src: owner.mac, dst: US.mac })
    .arp({ opcode: arp.IS_AT, hardwareSrc: owner.mac, protocolSrc: owner.address, hardwareDst: US.mac, protocolDst: US.address });
};

const answerToEcho = ({ IPv4: datagram, ICMP: request }) => {
  if (datagram.dst !== FAR_HOST || request.type !== icmp.ECHO_REQUEST) {
    return null;
  }

  if (datagram.timeToLive <= HOPS_TO_FAR_HOST.length) {
    return fromRouter()
      .ipv4({ src: HOPS_TO_FAR_HOST[datagram.timeToLive - 1], dst: US.address })
      .icmp({ type: icmp.TIME_EXCEEDED });
  }

  const { id, sequence } = request.toObject();

  return fromRouter()
    .ipv4({ src: FAR_HOST, dst: US.address })
    .icmp({ type: icmp.ECHO_REPLY, id, sequence });
};

const answerToSyn = ({ IPv4: datagram, TCP: segment }) => {
  if (segment.dst === SILENT_PORT) {
    return null;
  }

  const flags = segment.dst === OPEN_PORT ? { syn: 1, ack: 1 } : { rst: 1, ack: 1 };

  return fromRouter()
    .ipv4({ src: datagram.dst, dst: US.address })
    .tcp({ src: segment.dst, dst: segment.src, seq: 1, ack: segment.seq + 1, flags });
};

const answerToQuery = ({ IPv4: datagram, UDP: transport, DNS: query }) => {
  const [question] = query.questions;

  return fromRouter()
    .ipv4({ src: datagram.dst, dst: US.address })
    .udp({ src: transport.dst, dst: transport.src })
    .dns({
      id: query.id,
      qr: 1,
      questions: [question],
      answers: RESOLVED.map(address => ({ name: question.name, type: dns.TYPE_A, ttl: 300, rdata: address })),
    });
};

const answerTo = (layers) => {
  if (layers.ARP !== undefined) {
    return answerToArp(layers);
  }

  if (layers.ICMP !== undefined) {
    return answerToEcho(layers);
  }

  if (layers.TCP !== undefined) {
    return answerToSyn(layers);
  }

  if (layers.DNS !== undefined) {
    return answerToQuery(layers);
  }

  return null;
};

class DeviceOnAFakeNetwork extends Duplex {
  constructor() {
    super({ objectMode: true });
    this.sent = [];
  }

  _read() {}

  _write(packet, encoding, written) {
    const parsed = seen(packet);
    const answer = answerTo(parsed.layers);

    this.sent.push(parsed);

    if (answer !== null) {
      this.push(seen(answer));
    }

    written();
  }
}

installExpect(DeviceOnAFakeNetwork);

const fakeNetwork = () => {
  const devices = [];

  const system = {
    platform: 'darwin',
    async getRoutingTable() {
      return {
        en0: [
          { destination: 'default', gateway: ROUTER.address, prefixLength: 0, family: 'AF_INET', flags: ['U', 'G'], metric: 0 },
          { destination: '192.168.1.0', gateway: '0.0.0.0', prefixLength: 24, family: 'AF_INET', flags: ['U'], metric: 0 },
        ],
      };
    },
    async getArpTable() {
      return { en0: [{ ipAddr: ROUTER.address, hwAddr: ROUTER.mac }, { ipAddr: NEIGHBOUR.address, hwAddr: NEIGHBOUR.mac }] };
    },
    networkInterfaces() {
      return { en0: [{ address: US.address, cidr: `${US.address}/24`, family: 'IPv4', mac: US.mac, internal: false }] };
    },
    async provokeNeighbourDiscovery() {},
    openDevice() {
      const device = new DeviceOnAFakeNetwork();
      devices.push(device);
      return device;
    },
  };

  return { devices, wire: otw({ system }) };
};

const heardFrom = async (running, script = catalogue[running.name]) => {
  const heard = { done: null };

  for await (const { event, ...values } of running) {
    if (script.options.events) {
      assert.deepEqual(Object.keys(values).sort(), [...script.options.events[event]].sort(), `${running.name}.${event}`);
    }

    if (event === 'done') {
      heard.done = values;
    }
    else {
      heard[event] = [...(heard[event] ?? []), values];
    }
  }

  return heard;
};

test('arping tells who has an address, or that nobody answered', async () => {
  const { wire } = fakeNetwork();
  const running = arping(wire, { target: NEIGHBOUR.address, timeout: 100 });

  assert.ok(running instanceof Run);

  const { done: found } = await heardFrom(running);

  assert.equal(found.mac, NEIGHBOUR.mac);
  assert.equal(found.iface, 'en0');
  assert.equal(typeof found.ms, 'number');

  const { done: nobody } = await heardFrom(arping(wire, Object.assign(['192.168.1.77'], { timeout: 50 })));

  assert.deepEqual(nobody, { target: '192.168.1.77', iface: 'en0', mac: null, ms: null });

  await assert.rejects(heardFrom(arping(wire)), { code: 'EARGUMENT', message: 'arping needs target', usage: '<target> [--timeout 1000]' });
  assert.equal(usageOf(catalogue.synScan), '<target> [--ports 22,80,443] [--attempts 2] [--timeout 1000]');
  assert.equal(usageOf(catalogue.arpScan), '[--network ...] [--timeout 1000] [--concurrency ...]');

  wire.close();
});

test('arpScan asks a whole network and reports every host as it answers', async () => {
  const { wire, devices } = fakeNetwork();
  const { host: hosts, done } = await heardFrom(arpScan(wire, { network: '192.168.1.0/26', timeout: 50 }));

  assert.deepEqual(done.hosts, hosts);
  assert.deepEqual(hosts.map(({ address }) => address).sort(), [ROUTER.address, NEIGHBOUR.address].sort());
  assert.equal(hosts.find(({ address }) => address === NEIGHBOUR.address).mac, NEIGHBOUR.mac);
  assert.equal(devices[0].sent.length, 64);

  wire.close();
});

test('ping reports every reply and how many came back', async () => {
  const { wire } = fakeNetwork();
  const { reply: replies, done } = await heardFrom(ping(wire, { target: FAR_HOST, count: 3, interval: 0, timeout: 100 }));

  assert.deepEqual(done, { target: FAR_HOST, transmitted: 3, received: 3 });
  assert.deepEqual(replies.map(({ sequence }) => sequence), [1, 2, 3]);
  assert.equal(replies[0].bytes, 16);

  const silent = await heardFrom(ping(wire, { target: '192.168.1.50', count: 2, interval: 0, timeout: 30 }));

  assert.deepEqual(silent.done, { target: '192.168.1.50', transmitted: 2, received: 0 });
  assert.deepEqual(silent.timeout, [{ sequence: 1 }, { sequence: 2 }]);

  wire.close();
});

test('ping stops at once when it is stopped, in the middle of its pause', async () => {
  const { wire, devices } = fakeNetwork();
  const running = ping(wire, { target: FAR_HOST, count: 100, interval: 60000, timeout: 100 });

  running.once('reply', () => {
    running.stop();
  });

  await once(running, 'end');

  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });

  assert.equal(devices[0].sent.length, 1);
  assert.equal(activeRuns.size, 0);

  wire.close();
});

test('traceroute reports every hop until the target answers', async () => {
  const { wire } = fakeNetwork();
  const { hop: hops, done } = await heardFrom(traceroute(wire, { target: FAR_HOST, timeout: 100 }));

  assert.equal(done.target, FAR_HOST);
  assert.equal(done.reached, true);
  assert.deepEqual(done.hops, hops);
  assert.deepEqual(hops.map(({ hop, address }) => `${hop} ${address}`), ['1 192.168.1.1', '2 10.20.0.1', `3 ${FAR_HOST}`]);

  const { done: short } = await heardFrom(traceroute(wire, { target: FAR_HOST, maxHops: 2, timeout: 100 }));

  assert.equal(short.reached, false);
  assert.equal(short.hops.length, 2);

  wire.close();
});

test('synScan tells open, closed and filtered ports apart', async () => {
  const { wire, devices } = fakeNetwork();
  const { port: ports, done } = await heardFrom(synScan(wire, { target: NEIGHBOUR.address, ports: [OPEN_PORT, CLOSED_PORT, SILENT_PORT], timeout: 30 }));

  assert.deepEqual(done.ports, [
    { port: OPEN_PORT, state: 'open' },
    { port: CLOSED_PORT, state: 'closed' },
    { port: SILENT_PORT, state: 'filtered' },
  ]);

  assert.deepEqual(ports, done.ports);
  assert.equal(devices[0].sent.filter(({ layers }) => layers.TCP.dst === SILENT_PORT).length, 2);

  wire.close();
});

test('dig asks a resolver and reports every record of the answer', async () => {
  const { wire, devices } = fakeNetwork();
  const { answer: records, done } = await heardFrom(dig(wire, { name: 'example.com', resolver: '1.1.1.1', timeout: 100 }));

  assert.equal(done.rcode, 0);
  assert.equal(typeof done.ms, 'number');
  assert.deepEqual(done.answers.map(({ rdata }) => String(rdata)), RESOLVED);
  assert.deepEqual(records.map(({ record }) => String(record.rdata)), RESOLVED);
  assert.equal(devices[0].sent[0].layers.IPv4.dst, '1.1.1.1');

  wire.close();
});

test('every built-in script declares its summary fields', () => {
  for (const [name, script] of Object.entries(catalogue)) {
    assert.ok(Array.isArray(script.options.events?.done), name);
  }
});

test('the script of the recipe on writing scripts runs as it is written', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const recipe = fs.readFileSync(path.join(here, '..', 'recipes', 'scripts.md'), 'utf8');
  const [, source] = recipe.match(/```javascript\n([\s\S]*?)```/);
  const file = path.join(here, '.script-of-the-recipe.mjs');

  fs.writeFileSync(file, source);

  const script = await import(pathToFileURL(file).href).finally(() => {
    fs.rmSync(file);
  });

  const { wire, devices } = fakeNetwork();
  const running = run(script, wire, { target: FAR_HOST, count: 2, timeout: 100 });
  const { reply: replies, done } = await heardFrom(running, script);

  assert.deepEqual(replies.map(({ sequence }) => sequence), [1, 2]);
  assert.deepEqual(done, { target: FAR_HOST, transmitted: 2, received: 2 });
  assert.equal(devices[0].destroyed, true);

  wire.close();
});

test('a script says what it works over, and otw refuses to run it on a wire that does not speak it', async () => {
  const { wire } = fakeNetwork();
  const bluetooth = otw({ iface: 'hci0', system: { platform: 'linux' } });

  assert.deepEqual(pingOptions.protocols, ['ipv4']);
  assert.deepEqual(bluetooth.speaks, ['bluetooth']);
  assert.equal(isAvailable(pingOptions, wire), true);
  assert.equal(isAvailable(pingOptions, bluetooth), false);
  assert.equal(unsupportedReason('ping', pingOptions, bluetooth), 'ping works over ipv4, this wire speaks bluetooth');
  assert.equal(unsupportedReason('onlyOnLinux', { supported_os: ['linux'] }, wire), 'onlyOnLinux supports linux, this system is darwin');
  assert.equal(unsupportedReason('onlyOnLinux', { supported_os: ['linux'] }, bluetooth), null);

  await assert.rejects(runFile('ping', { iface: 'hci0', readyMade: true, scriptArguments: ['--target', FAR_HOST] }), {
    code: 'EUNSUPPORTEDWIRE',
    message: 'ping works over ipv4, this wire speaks bluetooth',
  });

  Wire.defaults.iface = null;
  wire.close();
});

test('the shell offers only the scripts its wire can run, wrapped by the same runtime', async () => {
  const overBluetooth = openSession({ iface: 'hci0' });
  const overEthernet = openSession({ iface: 'en0' });
  const { wire } = fakeNetwork();

  assert.deepEqual(Object.keys(overBluetooth.globals.Scripts), []);
  assert.deepEqual(Object.keys(overEthernet.globals.Scripts).sort(), ['arpScan', 'arping', 'dig', 'discovery', 'ping', 'synScan', 'traceroute', 'tun2socks']);

  const { done } = await heardFrom(overEthernet.globals.Scripts.ping(wire, { target: FAR_HOST, count: 1, timeout: 100 }));

  assert.deepEqual(done, { target: FAR_HOST, transmitted: 1, received: 1 });

  Wire.defaults.iface = null;
  wire.close();
});
