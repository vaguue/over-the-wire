import os from 'node:os';
import net from 'node:net';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';

import { getRoutingTable } from '#lib/routing';
import { getArpTable } from '#lib/arp';
import { gatewayFor } from '#lib/gateway';
import { PacketBuilder } from '#lib/packetBuilder';
import { LiveDevice } from '#lib/liveDevice';
import { FilterBuilder } from '#lib/filter';
import { Packet } from '#lib/packet';
import { answerTo } from '#lib/answers';
import { subnet, addressesToBeFound } from '#lib/addresses';
import { Topology } from '#lib/topology/index';
import { getMac, permanentMac, setMac, randomMac, normalizedMac, macError } from '#lib/mac';
import converters from '#lib/converters';
const { inetPton } = converters;
import socketModule from '#lib/socket';
const { AF_INET6 } = socketModule;
import { SocketStream } from '#lib/socketStream';
import { Tun } from '#lib/tun';
import { builderFor, describeSockets, ipSockets, probeSocket } from '#lib/socketBuilder';

const DEFAULT_CACHE_MS = 5000;
const DEFAULT_NEIGHBOUR_TIMEOUT_MS = 1000;
const NEIGHBOUR_POLL_INTERVAL_MS = 25;
const DISCARD_PORT = 9;
const UNSET_MAC = '00:00:00:00:00:00';
const MAC_PATTERN = /^([0-9a-f]{1,2}:){5}[0-9a-f]{1,2}$/i;

const isUsableMac = (mac) => {
  return typeof mac == 'string' && MAC_PATTERN.test(mac) && mac !== UNSET_MAC;
};

const withoutZone = (address) => {
  return address.split('%')[0];
};

const sameAddress = (left, right) => {
  const leftAddress = withoutZone(left);
  const rightAddress = withoutZone(right);

  if (net.isIPv6(leftAddress) && net.isIPv6(rightAddress)) {
    return inetPton(AF_INET6, leftAddress).equals(inetPton(AF_INET6, rightAddress));
  }

  return leftAddress === rightAddress;
};

const sleep = (ms) => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const letTheKernelResolve = (address, iface) => {
  return new Promise((resolve) => {
    const isIpv6 = net.isIPv6(address);
    const socket = dgram.createSocket(isIpv6 ? 'udp6' : 'udp4');
    const needsScope = isIpv6 && address.toLowerCase().startsWith('fe80');
    const target = needsScope ? `${address}%${iface}` : address;

    const finish = () => {
      socket.close();
      resolve();
    };

    socket.once('error', finish);
    socket.send(Buffer.alloc(1), DISCARD_PORT, target, finish);
  });
};

const captureExpressionOf = (filter) => {
  try {
    return filter.toString();
  }
  catch (err) {
    if (err.code !== 'ENOTEXPRESSIBLE') {
      throw err;
    }

    const notForACapture = new Error(`${err.message}, and a capture only takes a filter the kernel can run. Capture without it and check every packet yourself: if (filter.test(packet)) { ... }`);
    notForACapture.code = 'ENOTEXPRESSIBLE';
    throw notForACapture;
  }
};

class Wire {
  constructor({ iface = null, cacheMs = DEFAULT_CACHE_MS, neighbourTimeoutMs = DEFAULT_NEIGHBOUR_TIMEOUT_MS, topology = Wire.defaults.topology, system = {} } = {}) {
    this.iface = iface ?? Wire.defaults.iface;
    this.topology = topology ? new Topology() : null;
    this.rememberedInterfaces = new Set();
    this.cacheMs = cacheMs;
    this.neighbourTimeoutMs = neighbourTimeoutMs;
    this.system = {
      platform: os.platform(),
      getRoutingTable,
      getArpTable,
      getMac,
      permanentMac,
      setMac,
      randomMac,
      networkInterfaces: os.networkInterfaces,
      provokeNeighbourDiscovery: letTheKernelResolve,
      lookup: dns.lookup,
      openDevice: (options) => new LiveDevice(options),
      openSocket: (options) => new SocketStream(options),
      openTun: (options) => new Tun(options),
      socketConstants: socketModule,
      probeSocket: probeSocket(socketModule.Socket),
      ...system,
    };
    this.devices = new Map();
    this.lookups = new Map();
    this.openSockets = new Set();
    this.captures = new Set();
    this.originalMacs = new Map();
    this.socketSetup = null;
    this.socketProbes = new Map();
  }

  socketKinds() {
    return ipSockets;
  }

  socketsOfThisWire() {
    if (this.socketSetup === null) {
      const catalogue = describeSockets(this.socketKinds(), this.system.socketConstants, this.system.platform);
      this.socketSetup = { catalogue, Builder: builderFor(catalogue) };
    }

    return this.socketSetup;
  }

  get socketCatalogue() {
    return this.socketsOfThisWire().catalogue;
  }

  get sockets() {
    return this.socketCatalogue.constants;
  }

  rememberSocketAvailability({ domain, type, protocol }, reason) {
    const availability = { available: reason === null, reason };
    this.socketProbes.set(`${domain}/${type}/${protocol}`, availability);
    return availability;
  }

  socketAvailability({ domain, type, protocol }) {
    const known = this.socketProbes.get(`${domain}/${type}/${protocol}`);

    if (known !== undefined) {
      return known;
    }

    return this.rememberSocketAvailability({ domain, type, protocol }, this.system.probeSocket({ domain, type, protocol }));
  }

  socketSupport() {
    const { kinds, constants } = this.socketCatalogue;
    const rows = [];

    for (const [family, familyConstant] of Object.entries(kinds.families)) {
      for (const [type, typeConstant] of Object.entries(kinds.types)) {
        for (const [protocol, protocolConstant] of Object.entries(kinds.protocols)) {
          const absent = [familyConstant, typeConstant, protocolConstant].find(name => constants[name] === undefined);

          const availability = absent === undefined
            ? this.socketAvailability({ domain: constants[familyConstant], type: constants[typeConstant], protocol: constants[protocolConstant] })
            : { available: false, reason: `${absent} is not defined on ${this.system.platform}` };

          rows.push({ family, type, protocol, ...availability });
        }
      }
    }

    return rows;
  }

  cachedLookup(name, load) {
    const cached = this.lookups.get(name);

    if (cached !== undefined && Date.now() - cached.startedAt < this.cacheMs) {
      return cached.result;
    }

    const result = load();
    this.lookups.set(name, { startedAt: Date.now(), result });

    result.catch(() => {
      if (this.lookups.get(name)?.result === result) {
        this.lookups.delete(name);
      }
    });

    return result;
  }

  flush() {
    this.lookups.clear();
    this.socketProbes.clear();
    return this;
  }

  routingTable() {
    return this.cachedLookup('routes', () => this.system.getRoutingTable());
  }

  arpTable() {
    return this.cachedLookup('neighbours', () => this.system.getArpTable());
  }

  addressOf(host, family) {
    if (net.isIP(host) !== 0) {
      return Promise.resolve(host);
    }

    return this.cachedLookup(`address ${family} ${host}`, async () => {
      try {
        const { address } = await this.system.lookup(host, { family });
        return address;
      }
      catch (err) {
        const unknownHost = new Error(`${host} has no IPv${family} address: ${err.message}`);
        unknownHost.code = 'ENOTFOUND';
        throw unknownHost;
      }
    });
  }

  async route(destination = null, { iface = null } = {}) {
    const routes = await this.routingTable();
    const route = await gatewayFor(destination, { iface: iface ?? this.iface, routes });

    if (route === null) {
      const err = new Error(`No route to ${destination ?? 'the default gateway'}`);
      err.code = 'ENOROUTE';
      throw err;
    }

    return route;
  }

  async knownNeighbour(address, iface) {
    const table = await this.arpTable();
    const entry = (table[iface] ?? []).find(({ ipAddr, hwAddr }) => isUsableMac(hwAddr) && sameAddress(ipAddr, address));
    return entry?.hwAddr ?? null;
  }

  async neighbour(address, iface) {
    const alreadyKnown = await this.knownNeighbour(address, iface);

    if (alreadyKnown !== null) {
      return alreadyKnown;
    }

    await this.system.provokeNeighbourDiscovery(address, iface);

    const deadline = Date.now() + this.neighbourTimeoutMs;

    for (;;) {
      this.lookups.delete('neighbours');
      const discovered = await this.knownNeighbour(address, iface);

      if (discovered !== null) {
        return discovered;
      }

      if (Date.now() >= deadline) {
        return null;
      }

      await sleep(NEIGHBOUR_POLL_INTERVAL_MS);
    }
  }

  linkLayerOf(iface) {
    const entries = this.system.networkInterfaces()[iface] ?? [];

    if (entries.some(({ mac }) => isUsableMac(mac))) {
      return 'ethernet';
    }

    if (this.system.platform === 'linux') {
      return entries.some(({ internal }) => internal) ? 'ethernet-without-addresses' : 'none';
    }

    return 'loopback';
  }

  addresses(iface) {
    const entries = this.system.networkInterfaces()[iface] ?? [];

    return {
      mac: entries.find(({ mac }) => mac !== undefined)?.mac,
      ipv4: entries.find(({ family }) => family === 'IPv4')?.address,
      ipv6: entries.find(({ family }) => family === 'IPv6')?.address,
    };
  }

  networkOf(iface) {
    const entries = this.system.networkInterfaces()[iface] ?? [];
    const entry = entries.find(({ family }) => family === 'IPv4') ?? entries.find(({ family }) => family === 'IPv6');

    if (entry === undefined) {
      const err = new Error(`Interface ${iface} has no address, so it has no network to list`);
      err.code = 'ENOADDRESS';
      throw err;
    }

    return entry.cidr ?? entry.address;
  }

  subnet(network) {
    if (network !== undefined) {
      return subnet(network);
    }

    if (this.iface !== undefined && this.iface !== null) {
      return subnet(this.networkOf(this.iface));
    }

    return addressesToBeFound(async () => {
      return subnet(this.networkOf(await this.defaultInterface()));
    });
  }

  get speaks() {
    return ['ethernet', 'ipv4', 'ipv6'];
  }

  packet(options = {}) {
    return new PacketBuilder(this, options);
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    const parts = [this.iface ?? 'interface chosen by the routing table'];

    if (this.devices.size > 0) {
      parts.push(`sending through ${[...this.devices.keys()].join(', ')}`);
    }

    return `<Wire ${parts.join(' | ')}>`;
  }

  filter() {
    return new FilterBuilder();
  }

  socket() {
    const { Builder } = this.socketsOfThisWire();
    return new Builder(this);
  }

  tun(options = {}) {
    return this.track(this.system.openTun(options));
  }

  track(stream) {
    this.openSockets.add(stream);

    stream.once('close', () => {
      this.openSockets.delete(stream);
    });

    return stream;
  }

  interfaceIndex(iface) {
    const entries = this.system.networkInterfaces()[iface] ?? [];
    const scoped = entries.find(({ scopeid }) => scopeid !== undefined && scopeid > 0);

    return scoped?.scopeid ?? null;
  }

  async defaultInterface() {
    return this.iface ?? (await this.route(null)).iface;
  }

  async capture(filterOrOptions = {}) {
    const describesFilter = filterOrOptions instanceof FilterBuilder || typeof filterOrOptions == 'string';
    const options = describesFilter ? { filter: filterOrOptions } : { ...filterOrOptions };

    if (options.filter instanceof FilterBuilder) {
      const filter = options.filter;
      delete options.filter;

      const expression = captureExpressionOf(filter);

      if (expression.length > 0) {
        options.filter = expression;
      }
    }

    const iface = options.iface ?? await this.defaultInterface();
    const stream = this.remembered(this.system.openDevice({ ...options, iface }), iface);

    this.captures.add(stream);

    stream.once('close', () => {
      this.captures.delete(stream);
    });

    return stream;
  }

  remembered(stream, iface) {
    if (this.topology === null || this.rememberedInterfaces.has(iface)) {
      return stream;
    }

    const topology = this.topology;
    const push = stream.push;

    this.rememberedInterfaces.add(iface);

    stream.once('close', () => {
      this.rememberedInterfaces.delete(iface);
    });

    stream.push = function(packet, ...rest) {
      if (packet !== null && packet !== undefined) {
        topology.observe(packet);
      }

      return push.call(this, packet, ...rest);
    };

    return stream;
  }

  rememberingTopology() {
    if (this.topology === null) {
      const err = new Error('This wire does not remember what it sees. Make it with otw({ topology: true }), or pipe a capture into otw.topology()');
      err.code = 'ENOTOPOLOGY';
      throw err;
    }

    return this.topology;
  }

  display(options) {
    this.rememberingTopology().display(options);
  }

  async mac({ iface: requestedIface } = {}) {
    const iface = requestedIface ?? await this.defaultInterface();

    return {
      iface,
      current: this.system.getMac(iface),
      permanent: this.system.permanentMac(iface),
      original: this.originalMacs.get(iface) ?? null,
    };
  }

  async changeMac(addressOrOptions = {}) {
    const options = typeof addressOrOptions == 'string' ? { address: addressOrOptions } : addressOrOptions;
    const iface = options.iface ?? await this.defaultInterface();
    const address = options.address === undefined ? this.system.randomMac() : normalizedMac(options.address);
    const was = this.system.getMac(iface);
    const now = this.system.setMac(iface, address);

    if (!this.originalMacs.has(iface) && was !== null) {
      this.originalMacs.set(iface, was);
    }

    this.flush();
    return { iface, was, now };
  }

  async restoreMac({ iface: requestedIface } = {}) {
    const iface = requestedIface ?? await this.defaultInterface();
    const original = this.originalMacs.get(iface) ?? this.system.permanentMac(iface);

    if (original === null) {
      throw macError('ENOORIGINAL', `Nothing to go back to: the MAC address of ${iface} was not changed here and the system does not tell its permanent one. Give the address itself`);
    }

    const was = this.system.getMac(iface);
    const now = this.system.setMac(iface, original);

    this.originalMacs.delete(iface);
    this.flush();
    return { iface, was, now };
  }

  async deviceFor(requestedIface) {
    const iface = requestedIface ?? await this.defaultInterface();

    if (!this.devices.has(iface)) {
      this.devices.set(iface, this.remembered(this.system.openDevice({ iface }), iface));
    }

    return this.devices.get(iface);
  }

  send(packet) {
    return new Sending(this, packet);
  }

  close() {
    for (const device of this.devices.values()) {
      device.destroy();
    }

    this.devices.clear();

    for (const stream of this.openSockets) {
      stream.destroy();
    }

    this.openSockets.clear();

    for (const capture of this.captures) {
      capture.destroy();
    }

    this.captures.clear();
    return this;
  }
}

Wire.defaults = {
  iface: null,
  topology: false,
};

Wire.kinds = [];

Object.defineProperties(Wire.prototype, {
  p: {
    configurable: true,
    get() {
      return this.packet();
    },
  },
  f: {
    configurable: true,
    get() {
      return this.filter();
    },
  },
  s: {
    configurable: true,
    get() {
      return this.socket();
    },
  },
});

Wire.prototype.c = Wire.prototype.capture;
Wire.prototype.w = Wire.prototype.send;

const writeTo = (device, packet) => {
  return new Promise((resolve, reject) => {
    device.write(packet, (err) => {
      if (err) {
        reject(err);
        return;
      }
      resolve();
    });
  });
};

const isExpectOptions = (value) => {
  return value !== null
    && typeof value == 'object'
    && !(value instanceof FilterBuilder)
    && !(value instanceof Packet)
    && typeof value.matches != 'function'
    && ('timeout' in value);
};

class Sending {
  constructor(wire, description) {
    this.wire = wire;
    this.description = description;
    this.resolution = null;
    this.delivery = null;
  }

  resolvedPacket() {
    if (this.resolution === null) {
      this.resolution = this.description instanceof PacketBuilder
        ? this.description.exec()
        : Promise.resolve(this.description);
    }

    return this.resolution;
  }

  async write() {
    const packet = await this.resolvedPacket();
    const device = await this.wire.deviceFor(packet.iface?.name);
    await writeTo(device, packet);
    return packet;
  }

  deliver() {
    if (this.delivery === null) {
      this.delivery = this.write();
    }

    return this.delivery;
  }

  then(onDelivered, onFailed) {
    return this.deliver().then(onDelivered, onFailed);
  }

  catch(onFailed) {
    return this.deliver().catch(onFailed);
  }

  finally(onSettled) {
    return this.deliver().finally(onSettled);
  }

  answerMatcher(filter, packet) {
    if (typeof filter == 'function') {
      return filter;
    }

    if (filter !== undefined && filter !== null) {
      const described = FilterBuilder.from(filter);
      return candidate => described.test(candidate);
    }

    return packet instanceof Packet ? answerTo(packet) : () => true;
  }

  async expect(filter, options) {
    if (options === undefined && isExpectOptions(filter)) {
      options = filter;
      filter = undefined;
    }

    const packet = await this.resolvedPacket();
    const device = await this.wire.deviceFor(packet.iface?.name);
    const sentBytes = packet instanceof Packet ? packet.buffer : packet;
    const matches = this.answerMatcher(filter, packet);

    const isAnAnswer = (candidate) => {
      return !candidate.buffer.equals(sentBytes) && matches(candidate);
    };

    const answer = device.expect(isAnAnswer, options);
    await this.deliver();
    return answer;
  }
}

Sending.prototype.ex = Sending.prototype.expect;

const otw = (ifaceOrOptions = {}) => {
  const options = typeof ifaceOrOptions == 'string' ? { iface: ifaceOrOptions } : ifaceOrOptions;
  const Kind = Wire.kinds.find(candidate => candidate.claims(options.iface ?? Wire.defaults.iface)) ?? Wire;

  return new Kind(options);
};

export { otw, Wire, Sending };
export default { otw, Wire };
