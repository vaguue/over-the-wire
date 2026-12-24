import { isIPv4 } from 'node:net';

import { arp, dhcp, dns, nbns, ssdp } from '#lib/protocols';

const MULTICAST_BIT = 0x01;
const FORWARDS_FROM_THIS_MANY_ADDRESSES = 5;
const ROUTER_ADVERTISEMENT = 134;
const DNS_PORT = 53;
const SERVICE_ENUMERATION = '_services._dns-sd._udp.local';
const LOCAL_DOMAIN = '.local';
const UNSPECIFIED_ADDRESSES = ['0.0.0.0', '::'];
const IPV4_BROADCAST = '255.255.255.255';
const FIRST_IPV4_MULTICAST_OCTET = 224;
const IPV6_MULTICAST_PREFIX = 'ff';
const SERVICE_TYPE = /(^|\.)(_[^.]+\._(tcp|udp))\.local$/;
const FRIENDLY_NAME_KEYS = ['fn', 'n'];
const MODEL_KEYS = ['md', 'model', 'ty'];
const MANUFACTURER_KEYS = ['manufacturer', 'usb_MFG'];
const UNKNOWN_HARDWARE_ADDRESS = '00:00:00:00:00:00';
const REVERSE_IPV4_DOMAIN = '.in-addr.arpa';
const UPNP_DEVICE_TYPE = /^urn:[^:]+:device:([^:]+)/;
const HEXADECIMAL = 16;

const KIND_OF_UPNP_DEVICE = {
  MediaRenderer: 'media',
  MediaServer: 'media',
  Printer: 'printer',
};

const ROLE_OF_UPNP_DEVICE = {
  InternetGatewayDevice: 'internet gateway',
};

const ROLE_OF_NETBIOS_SUFFIX = {
  [nbns.SUFFIX_FILE_SERVER]: 'file server',
  [nbns.SUFFIX_MASTER_BROWSER]: 'master browser',
};

const KIND_OF_SERVICE = [
  { kind: 'printer', services: ['_ipp._tcp', '_ipps._tcp', '_printer._tcp', '_pdl-datastream._tcp', '_scanner._tcp', '_uscan._tcp'] },
  { kind: 'media', services: ['_airplay._tcp', '_raop._tcp', '_googlecast._tcp', '_spotify-connect._tcp', '_sonos._tcp', '_roku._tcp', '_amzn-wplay._tcp'] },
  { kind: 'phone', services: ['_apple-mobdev2._tcp', '_remotepairing._tcp'] },
  { kind: 'storage', services: ['_smb._tcp', '_afpovertcp._tcp', '_nfs._tcp', '_adisk._tcp'] },
];

const isUnicast = (hardwareAddress) => {
  return (parseInt(hardwareAddress.slice(0, 2), 16) & MULTICAST_BIT) === 0 && hardwareAddress !== '00:00:00:00:00:00';
};

const isSpecified = (address) => {
  return address !== undefined && address !== null && !UNSPECIFIED_ADDRESSES.includes(address);
};

const isOfOneHost = (address) => {
  if (!isSpecified(address) || address === IPV4_BROADCAST) {
    return false;
  }

  if (isIPv4(address)) {
    return Number(address.split('.')[0]) < FIRST_IPV4_MULTICAST_OCTET;
  }

  return !address.toLowerCase().startsWith(IPV6_MULTICAST_PREFIX);
};

const reverseNameOf = (address) => {
  return `${address.split('.').reverse().join('.')}${REVERSE_IPV4_DOMAIN}`;
};

const netbiosNameOf = ({ name, suffix, group }) => {
  const shown = `${name}<${suffix.toString(HEXADECIMAL).padStart(2, '0')}>`;

  return group ? `${shown} group` : shown;
};

const hostOfLocation = (location) => {
  try {
    return new URL(location).hostname;
  }
  catch (err) {
    return null;
  }
};

const apartFromCase = (names) => {
  const told = new Map();

  for (const name of names) {
    if (!told.has(name.toLowerCase())) {
      told.set(name.toLowerCase(), name);
    }
  }

  return [...told.values()];
};

const hostNameOf = (name) => {
  return name.endsWith(LOCAL_DOMAIN) ? name.slice(0, -LOCAL_DOMAIN.length) : name;
};

const optionOf = (configuration, type) => {
  for (const option of configuration.options ?? []) {
    if (option.type === type) {
      return option.value;
    }
  }

  return undefined;
};

const addressIn = (value) => {
  return Buffer.isBuffer(value) && value.length >= 4 ? [...value.subarray(0, 4)].join('.') : null;
};

class InternetObserver {
  constructor() {
    this.hosts = new Map();
    this.conversations = new Map();
    this.routerAddresses = new Set();
  }

  hostOf(hardwareAddress) {
    const known = this.hosts.get(hardwareAddress);

    if (known !== undefined) {
      return known;
    }

    const host = {
      hardwareAddress,
      packets: 0,
      ownAddresses: new Set(),
      carriedAddresses: new Set(),
      names: new Set(),
      friendlyNames: new Set(),
      services: new Map(),
      openPorts: new Map(),
      roles: new Set(),
      details: new Map(),
      said: new Map(),
      deviceTypes: new Set(),
      askedWhoHas: new Set(),
      configuredRouters: new Set(),
    };

    this.hosts.set(hardwareAddress, host);

    return host;
  }

  conversationBetween(from, to) {
    const key = [from, to].sort().join(' ');
    const known = this.conversations.get(key);

    if (known !== undefined) {
      return known;
    }

    const conversation = { ends: [from, to].sort(), packets: 0, addresses: new Map() };
    this.conversations.set(key, conversation);

    return conversation;
  }

  observe(packet) {
    const link = packet.layers.Ethernet;

    if (link === undefined || !isUnicast(link.src)) {
      return false;
    }

    const sender = this.hostOf(link.src);
    const network = packet.layers.IPv4 ?? packet.layers.IPv6;
    const receiver = isUnicast(link.dst) ? this.hostOf(link.dst) : null;

    sender.packets++;

    if (network !== undefined && isOfOneHost(network.src)) {
      sender.carriedAddresses.add(network.src);
    }

    if (receiver !== null) {
      this.conversationBetween(link.src, link.dst).packets++;
    }

    if (network !== undefined && receiver !== null && isOfOneHost(network.src)) {
      this.conversationBetween(link.src, link.dst).addresses.set(link.src, network.src);
    }

    if (network !== undefined && receiver !== null && isOfOneHost(network.dst)) {
      receiver.carriedAddresses.add(network.dst);
      this.conversationBetween(link.src, link.dst).addresses.set(link.dst, network.dst);
    }

    this.observeAddressResolution(packet, sender);
    this.observeConfiguration(packet, sender);
    this.observeNames(packet, sender, network);
    this.observeNetbios(packet, sender, network);
    this.observeDeviceAnnouncement(packet, sender, network);
    this.observeLinkLocalNames(packet, sender, network);
    this.observeRouterAdvertisement(packet, sender);
    this.observeTransport(packet, sender, network);

    return true;
  }

  observeAddressResolution(packet, sender) {
    const resolution = packet.layers.ARP;

    if (resolution === undefined) {
      return;
    }

    if (isSpecified(resolution.protocolSrc) && resolution.hardwareSrc === sender.hardwareAddress) {
      sender.ownAddresses.add(resolution.protocolSrc);
    }

    if (resolution.opcode === arp.WHO_HAS && isSpecified(resolution.protocolDst) && resolution.protocolDst !== resolution.protocolSrc) {
      sender.askedWhoHas.add(resolution.protocolDst);
    }
  }

  observeConfiguration(packet, sender) {
    const configuration = packet.layers.DHCP;

    if (configuration === undefined) {
      return;
    }

    if (configuration.opCode === dhcp.BOOT_REQUEST) {
      const hostName = optionOf(configuration, dhcp.OPTION_HOST_NAME);

      if (Buffer.isBuffer(hostName) && hostName.length > 0) {
        sender.names.add(hostName.toString());
      }

      return;
    }

    sender.roles.add('dhcp server');

    const router = addressIn(optionOf(configuration, dhcp.OPTION_ROUTER));

    if (router !== null) {
      this.routerAddresses.add(router);
    }

    const client = configuration.clientHardwareAddress;

    if (typeof client != 'string' || !isUnicast(client)) {
      return;
    }

    if (isSpecified(configuration.yourIpAddress)) {
      this.hostOf(client).ownAddresses.add(configuration.yourIpAddress);
    }

    if (router !== null) {
      this.hostOf(client).configuredRouters.add(router);
    }
  }

  observeNames(packet, sender, network) {
    const message = packet.layers.MDNS;

    if (message === undefined || message.qr !== dns.RESPONSE) {
      return;
    }

    const records = [...(message.answers ?? []), ...(message.additional ?? [])];

    for (const record of records) {
      this.observeRecord(record, sender, network);
    }
  }

  observeRecord(record, sender, network) {
    if (record.type === dns.TYPE_A || record.type === dns.TYPE_AAAA) {
      if (record.rdata === network?.src || sender.ownAddresses.has(record.rdata)) {
        sender.ownAddresses.add(record.rdata);
        sender.names.add(hostNameOf(record.name));
      }

      return;
    }

    const serviceType = record.name.match(SERVICE_TYPE)?.[2];

    if (record.type === dns.TYPE_PTR && record.name === SERVICE_ENUMERATION) {
      const enumerated = String(record.rdata).match(SERVICE_TYPE)?.[2];

      if (enumerated !== undefined) {
        this.serviceOf(sender, enumerated);
      }

      return;
    }

    if (serviceType === undefined) {
      return;
    }

    const service = this.serviceOf(sender, serviceType);

    if (record.type === dns.TYPE_PTR) {
      service.instances.add(String(record.rdata).replace(`.${serviceType}.local`, ''));
    }

    if (record.type === dns.TYPE_SRV) {
      service.instances.add(record.name.replace(`.${serviceType}.local`, ''));
      service.port = record.rdata.port;
      service.target = hostNameOf(record.rdata.target);
    }

    if (record.type === dns.TYPE_TXT && Array.isArray(record.rdata)) {
      for (const entry of record.rdata) {
        service.text.add(String(entry));
        this.observeDescription(String(entry), sender);
      }
    }
  }

  saidOver(protocol, sender, fact) {
    const facts = sender.said.get(protocol) ?? new Set();

    facts.add(fact);
    sender.said.set(protocol, facts);
  }

  speaksForItself(sender, network) {
    return network !== undefined && isOfOneHost(network.src) && !this.forwards(sender);
  }

  observeNetbios(packet, sender, network) {
    const message = packet.layers.NBNS;

    if (message === undefined || message.qr !== nbns.RESPONSE || !this.speaksForItself(sender, network)) {
      return;
    }

    for (const record of message.answers ?? []) {
      if (record.type === nbns.TYPE_NB && Array.isArray(record.rdata)) {
        this.observeNetbiosAddresses(record, sender, network);
      }

      if (record.type === nbns.TYPE_NBSTAT && Array.isArray(record.rdata?.names)) {
        this.observeNodeStatus(record.rdata, sender, network);
      }
    }
  }

  observeNetbiosAddresses(record, sender, network) {
    const isOwn = record.rdata.some(({ address, group }) => !group && address === network.src);

    if (!isOwn) {
      return;
    }

    sender.ownAddresses.add(network.src);

    if (record.name !== nbns.ANY_NAME) {
      sender.names.add(record.name);
      this.saidOver('netbios', sender, netbiosNameOf({ ...record, group: false }));
    }
  }

  observeNodeStatus({ names, hardwareAddress }, sender, network) {
    const namesItsHardware = hardwareAddress !== null && hardwareAddress !== UNKNOWN_HARDWARE_ADDRESS;

    if (namesItsHardware && hardwareAddress !== sender.hardwareAddress) {
      return;
    }

    if (namesItsHardware) {
      sender.ownAddresses.add(network.src);
    }

    for (const entry of names) {
      const role = ROLE_OF_NETBIOS_SUFFIX[entry.suffix];

      this.saidOver('netbios', sender, netbiosNameOf(entry));

      if (!entry.group && entry.suffix === nbns.SUFFIX_WORKSTATION) {
        sender.names.add(entry.name);
      }

      if (entry.group && entry.suffix === nbns.SUFFIX_WORKSTATION) {
        sender.details.set('workgroup', entry.name);
      }

      if (!entry.group && role !== undefined) {
        sender.roles.add(role);
      }
    }
  }

  observeDeviceAnnouncement(packet, sender, network) {
    const message = packet.layers.SSDP;

    if (message === undefined || message.error !== null || !this.speaksForItself(sender, network)) {
      return;
    }

    const { headers } = message;
    const isAnswer = message.status === ssdp.STATUS_OK;
    const isAlive = message.method === ssdp.METHOD_NOTIFY && headers.nts === ssdp.ALIVE;

    if (!isAnswer && !isAlive) {
      return;
    }

    const deviceType = (headers.st ?? headers.nt ?? '').match(UPNP_DEVICE_TYPE)?.[1];

    if (headers.location !== undefined && hostOfLocation(headers.location) === network.src) {
      sender.ownAddresses.add(network.src);
    }

    if (deviceType !== undefined) {
      sender.deviceTypes.add(deviceType);
      this.saidOver('ssdp', sender, deviceType);
    }

    if (ROLE_OF_UPNP_DEVICE[deviceType] !== undefined) {
      sender.roles.add(ROLE_OF_UPNP_DEVICE[deviceType]);
    }

    if (headers.server !== undefined) {
      this.saidOver('ssdp', sender, `server ${headers.server}`);
    }

    if (headers.location !== undefined) {
      this.saidOver('ssdp', sender, `description ${headers.location}`);
    }
  }

  observeLinkLocalNames(packet, sender, network) {
    const message = packet.layers.LLMNR;

    if (message === undefined || message.qr !== dns.RESPONSE || !this.speaksForItself(sender, network)) {
      return;
    }

    for (const record of message.answers ?? []) {
      const isOwnAddress = (record.type === dns.TYPE_A || record.type === dns.TYPE_AAAA) && record.rdata === network.src;
      const isOwnName = record.type === dns.TYPE_PTR && isIPv4(network.src) && record.name.toLowerCase() === reverseNameOf(network.src);
      const name = isOwnName ? String(record.rdata) : record.name;

      if (isOwnAddress || isOwnName) {
        sender.ownAddresses.add(network.src);
        sender.names.add(name);
        this.saidOver('llmnr', sender, name);
      }
    }
  }

  observeDescription(entry, sender) {
    const separator = entry.indexOf('=');

    if (separator < 1 || separator === entry.length - 1) {
      return;
    }

    const key = entry.slice(0, separator);
    const value = entry.slice(separator + 1);

    if (FRIENDLY_NAME_KEYS.includes(key)) {
      sender.friendlyNames.add(value);
    }

    if (MODEL_KEYS.includes(key)) {
      sender.details.set('model', value);
    }

    if (MANUFACTURER_KEYS.includes(key)) {
      sender.details.set('manufacturer', value);
    }
  }

  serviceOf(host, type) {
    const known = host.services.get(type);

    if (known !== undefined) {
      return known;
    }

    const service = { type, instances: new Set(), port: null, target: null, text: new Set() };
    host.services.set(type, service);

    return service;
  }

  observeRouterAdvertisement(packet, sender) {
    if (packet.layers.ICMPv6?.type === ROUTER_ADVERTISEMENT) {
      sender.roles.add('router');
    }
  }

  observeTransport(packet, sender, network) {
    const segment = packet.layers.TCP;

    if (network === undefined) {
      return;
    }

    if (segment !== undefined && segment.flags?.syn === 1 && segment.flags?.ack === 1) {
      sender.openPorts.set(`${network.src} tcp/${segment.src}`, { address: network.src, port: segment.src, protocol: 'tcp' });
    }

    if (packet.layers.DNS?.qr === dns.RESPONSE && packet.layers.UDP?.src === DNS_PORT) {
      sender.openPorts.set(`${network.src} udp/${DNS_PORT}`, { address: network.src, port: DNS_PORT, protocol: 'udp', role: 'dns server' });
    }
  }

  forwards(host) {
    if (host.roles.has('router')) {
      return true;
    }

    if ([...host.ownAddresses].some(address => this.routerAddresses.has(address))) {
      return true;
    }

    const foreign = [...host.carriedAddresses].filter(address => !host.ownAddresses.has(address));

    return foreign.length >= FORWARDS_FROM_THIS_MANY_ADDRESSES;
  }

  addressesOf(host, forwards) {
    return forwards ? [...host.ownAddresses] : [...new Set([...host.ownAddresses, ...host.carriedAddresses])];
  }

  kindOf(host, forwards) {
    if (forwards) {
      return 'router';
    }

    for (const { kind, services } of KIND_OF_SERVICE) {
      if (services.some(service => host.services.has(service))) {
        return kind;
      }
    }

    for (const deviceType of host.deviceTypes) {
      if (KIND_OF_UPNP_DEVICE[deviceType] !== undefined) {
        return KIND_OF_UPNP_DEVICE[deviceType];
      }
    }

    return 'computer';
  }

  describedHost(host) {
    const forwards = this.forwards(host);
    const addresses = this.addressesOf(host, forwards);
    const ownPorts = [...host.openPorts.values()].filter(({ address }) => addresses.includes(address));
    const roles = new Set(host.roles);

    if (forwards) {
      roles.add('router');
    }

    for (const { role } of ownPorts) {
      if (role !== undefined) {
        roles.add(role);
      }
    }

    return {
      id: `ethernet ${host.hardwareAddress}`,
      medium: 'internet',
      kind: this.kindOf(host, forwards),
      hardwareAddress: host.hardwareAddress,
      addresses: addresses.sort((left, right) => Number(isIPv4(right)) - Number(isIPv4(left))),
      names: apartFromCase([...host.friendlyNames, ...host.names]),
      roles: [...roles],
      services: [...host.services.values()].map(({ type, instances, port, target, text }) => {
        return { type, instances: [...instances], port, target, text: [...text] };
      }),
      openPorts: ownPorts.map(({ port, protocol }) => `${protocol}/${port}`).filter((port, index, ports) => ports.indexOf(port) === index),
      reachedThroughIt: forwards ? [...host.carriedAddresses].filter(address => !host.ownAddresses.has(address)).length : 0,
      packets: host.packets,
      details: Object.fromEntries(host.details),
      said: Object.fromEntries([...host.said].map(([protocol, facts]) => [protocol, [...facts]])),
    };
  }

  evidenceOfGateway(host, router) {
    const routerAddresses = [...router.ownAddresses];

    if (routerAddresses.some(address => host.configuredRouters.has(address))) {
      return 'dhcp';
    }

    if (routerAddresses.some(address => host.askedWhoHas.has(address))) {
      return 'arp';
    }

    return null;
  }

  inferredLinks(byHardwareAddress) {
    const routers = [...this.hosts.values()].filter(host => byHardwareAddress.get(host.hardwareAddress).kind === 'router');
    const links = [];

    for (const host of this.hosts.values()) {
      const device = byHardwareAddress.get(host.hardwareAddress);

      if (device.kind === 'router') {
        continue;
      }

      const exchangesWith = router => this.conversations.has([host.hardwareAddress, router.hardwareAddress].sort().join(' '));
      const gateways = routers.filter(router => !exchangesWith(router) && this.evidenceOfGateway(host, router) !== null);

      for (const router of gateways) {
        links.push({
          from: byHardwareAddress.get(router.hardwareAddress).id,
          to: device.id,
          kind: 'inferred',
          evidence: this.evidenceOfGateway(host, router),
          label: device.addresses[0] ?? null,
          packets: 0,
        });
      }

      const [onlyRouter] = routers;
      const linkedToARouter = gateways.length > 0 || routers.some(exchangesWith);

      if (routers.length === 1 && !linkedToARouter && host.packets > 0) {
        links.push({
          from: byHardwareAddress.get(onlyRouter.hardwareAddress).id,
          to: device.id,
          kind: 'inferred',
          evidence: 'heard',
          label: device.addresses[0] ?? null,
          packets: 0,
        });
      }
    }

    return links;
  }

  picture() {
    const devices = [...this.hosts.values()].map(host => this.describedHost(host));
    const byHardwareAddress = new Map(devices.map(device => [device.hardwareAddress, device]));
    const links = [];

    for (const { ends, packets, addresses } of this.conversations.values()) {
      const [left, right] = ends.map(end => byHardwareAddress.get(end));
      const leaf = left.kind === 'router' ? right : left;

      links.push({
        from: left.id,
        to: right.id,
        kind: 'factual',
        evidence: 'traffic',
        label: leaf.addresses.find(address => address === addresses.get(leaf.hardwareAddress)) ?? leaf.addresses[0] ?? null,
        packets,
      });
    }

    links.push(...this.inferredLinks(byHardwareAddress));

    for (const router of devices.filter(device => device.reachedThroughIt > 0)) {
      const beyond = {
        id: `beyond ${router.hardwareAddress}`,
        medium: 'internet',
        kind: 'cloud',
        hardwareAddress: null,
        addresses: [],
        names: [`${router.reachedThroughIt} addresses beyond`],
        roles: [],
        services: [],
        openPorts: [],
        reachedThroughIt: 0,
        packets: 0,
        details: {},
        said: {},
      };

      devices.push(beyond);
      links.push({ from: router.id, to: beyond.id, kind: 'inferred', evidence: 'forwarding', label: null, packets: 0 });
    }

    return { devices, links };
  }
}

export { InternetObserver };
export default { InternetObserver };
