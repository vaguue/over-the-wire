import { isIPv4 } from 'node:net';

import { mdns, nbns, ssdp, llmnr, Topology } from '#lib/index';

const SERVICE_NAME = /\._(tcp|udp)\.local$/;
const HARDWARE_ADDRESS = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;
const MULTICAST_BIT = 0x01;
const HEXADECIMAL = 16;
const NOBODY = '00:00:00:00:00:00';
const REVERSE_IPV4_DOMAIN = 'in-addr.arpa';

const PORT_OF = {
  mdns: mdns.PORT,
  netbios: nbns.PORT,
  ssdp: ssdp.PORT,
  llmnr: llmnr.PORT,
};

const keyOf = ({ name, type }) => {
  return `${type} ${name}`;
};

export const options = {
  description: 'Discover the devices and services of the local network over mDNS, NetBIOS, SSDP and LLMNR.',
  protocols: ['ipv4'],
  args: {
    timeout: { default: 3000 },
    over: { default: 'mdns,netbios,ssdp,llmnr' },
    topology: {},
  },
  events: {
    question: ['protocol', 'to', 'name', 'type'],
    answer: ['protocol', 'from', 'record'],
    done: ['topology', 'asked', 'answered'],
  },
};

const protocolsIn = (over) => {
  const names = Array.isArray(over) ? over : String(over).split(',');
  const wanted = names.map(name => name.trim()).filter(name => name.length > 0);
  const unknown = wanted.find(name => PORT_OF[name] === undefined);

  if (unknown !== undefined || wanted.length === 0) {
    const err = new Error(`discovery asks over ${Object.keys(PORT_OF).join(', ')}: ${unknown ?? 'nothing'} is not one of them`);
    err.code = 'EARGUMENT';
    throw err;
  }

  return wanted;
};

const isOfOneDevice = (hardwareAddress) => {
  if (!HARDWARE_ADDRESS.test(hardwareAddress ?? '') || hardwareAddress === NOBODY) {
    return false;
  }

  return (parseInt(hardwareAddress.slice(0, 2), HEXADECIMAL) & MULTICAST_BIT) === 0;
};

const reverseNameOf = (address) => {
  return `${address.split('.').reverse().join('.')}.${REVERSE_IPV4_DOMAIN}`;
};

const questionsAfter = (message) => {
  const records = [...(message.answers ?? []), ...(message.additional ?? [])];
  const carried = new Set(records.map(keyOf));
  const wanted = [];

  for (const record of records) {
    if (record.type === mdns.TYPE_PTR && record.name === mdns.ALL_SERVICES) {
      wanted.push({ name: String(record.rdata), type: mdns.TYPE_PTR });
    }
    else if (record.type === mdns.TYPE_PTR && SERVICE_NAME.test(record.name)) {
      wanted.push({ name: String(record.rdata), type: mdns.TYPE_SRV }, { name: String(record.rdata), type: mdns.TYPE_TXT });
    }
    else if (record.type === mdns.TYPE_SRV) {
      wanted.push({ name: record.rdata.target, type: mdns.TYPE_A }, { name: record.rdata.target, type: mdns.TYPE_AAAA });
    }
  }

  return wanted.filter(question => !carried.has(keyOf(question)));
};

const QUERY_OF = {
  mdns(wire, { to, name, type }) {
    return wire.packet()
      .ipv4({ dst: to, timeToLive: mdns.HOP_LIMIT })
      .udp({ src: mdns.PORT, dst: mdns.PORT })
      .mdns({ questions: [{ name, type }] });
  },

  netbios(wire, { to, name, type }, hardwareAddress) {
    return wire.packet()
      .ethernet({ dst: hardwareAddress })
      .ipv4({ dst: to })
      .udp({ dst: nbns.PORT })
      .nbns({ questions: [{ name, type }] });
  },

  ssdp(wire, { to, name }) {
    return wire.packet()
      .ipv4({ dst: to, timeToLive: ssdp.HOP_LIMIT })
      .udp({ src: ssdp.PORT, dst: ssdp.PORT })
      .ssdp({ headers: { st: name } });
  },

  llmnr(wire, { to, name, type }) {
    return wire.packet()
      .ipv4({ dst: to })
      .udp({ dst: llmnr.PORT })
      .llmnr({ questions: [{ name, type }] });
  },
};

const ANSWERS_IN = {
  mdns(packet) {
    const message = packet.layers.MDNS;

    if (message === undefined || message.qr !== 1) {
      return [];
    }

    return [...(message.answers ?? []), ...(message.additional ?? [])].map((record) => {
      return { key: keyOf(record), record };
    });
  },

  netbios(packet, from) {
    const message = packet.layers.NBNS;

    if (message === undefined || message.qr !== nbns.RESPONSE) {
      return [];
    }

    return (message.answers ?? []).map((record) => {
      return { key: `${from} ${keyOf(record)}`, record };
    });
  },

  ssdp(packet, from) {
    const message = packet.layers.SSDP;

    if (message === undefined || message.error !== null) {
      return [];
    }

    const { headers } = message;
    const isAnswer = message.status === ssdp.STATUS_OK;
    const isAlive = message.method === ssdp.METHOD_NOTIFY && headers.nts === ssdp.ALIVE;

    if (!isAnswer && !isAlive) {
      return [];
    }

    return [{ key: headers.usn ?? `${from} ${headers.st ?? headers.nt}`, record: headers }];
  },

  llmnr(packet, from) {
    const message = packet.layers.LLMNR;

    if (message === undefined || message.qr !== llmnr.RESPONSE) {
      return [];
    }

    return (message.answers ?? []).map((record) => {
      return { key: `${from} ${keyOf(record)}`, record };
    });
  },
};

export async function setup(wire, { topology = wire.topology ?? new Topology(), over }) {
  const iface = await wire.defaultInterface();
  const seenByTheWire = topology === wire.topology && !wire.rememberedInterfaces.has(iface);
  const protocols = protocolsIn(over);
  const [first, ...rest] = protocols.map(protocol => PORT_OF[protocol]);
  const filter = rest.reduce((either, port) => either.or(wire.filter().udp({ port })), wire.filter().udp({ port: first }));

  this.iface = iface;
  this.protocols = protocols;
  this.topology = topology;
  this.observes = !seenByTheWire;
  this.capture = await wire.capture(filter);
}

export default async function discovery(wire, { timeout }) {
  const asked = new Set();
  const known = new Set();
  const met = new Set();
  const ownAddress = wire.addresses(this.iface).ipv4;

  const speaks = (protocol) => {
    return this.protocols.includes(protocol);
  };

  const askOnce = async (question, hardwareAddress) => {
    const key = `${question.protocol} ${question.to} ${keyOf(question)}`;

    if (asked.has(key) || known.has(`${question.protocol} ${keyOf(question)}`)) {
      return;
    }

    asked.add(key);

    const query = await QUERY_OF[question.protocol](wire, question, hardwareAddress);

    if (this.capture.destroyed) {
      return;
    }

    this.capture.write(query);
    this.emit('question', question);
  };

  const meet = async (address, hardwareAddress) => {
    if (!isIPv4(address ?? '') || !isOfOneDevice(hardwareAddress) || address === ownAddress || met.has(address)) {
      return;
    }

    met.add(address);

    if (speaks('netbios')) {
      await askOnce({ protocol: 'netbios', to: address, name: nbns.ANY_NAME, type: nbns.TYPE_NBSTAT }, hardwareAddress);
    }

    if (speaks('llmnr')) {
      await askOnce({ protocol: 'llmnr', to: llmnr.ADDRESS_IPV4, name: reverseNameOf(address), type: llmnr.TYPE_PTR });
    }
  };

  const meetTheKnown = async () => {
    const neighbours = (await wire.arpTable())[this.iface] ?? [];

    for (const { ipAddr, hwAddr } of neighbours) {
      await meet(ipAddr, hwAddr);
    }

    for (const { hardwareAddress, addresses } of this.topology.picture().devices) {
      for (const address of addresses) {
        await meet(address, hardwareAddress);
      }
    }
  };

  await new Promise((resolve, reject) => {
    this.timer = setTimeout(resolve, timeout);
    this.capture.once('close', resolve);
    this.capture.once('error', reject);

    this.capture.on('data', (packet) => {
      const from = (packet.layers.IPv4 ?? packet.layers.IPv6)?.src;

      if (this.observes) {
        this.topology.observe(packet);
      }

      meet(packet.layers.IPv4?.src, packet.layers.Ethernet?.src).catch(reject);

      for (const protocol of this.protocols) {
        for (const { key, record } of ANSWERS_IN[protocol](packet, from)) {
          if (!known.has(`${protocol} ${key}`)) {
            known.add(`${protocol} ${key}`);
            this.emit('answer', { protocol, from, record });
          }
        }
      }

      if (speaks('mdns') && packet.layers.MDNS?.qr === 1) {
        for (const question of questionsAfter(packet.layers.MDNS)) {
          askOnce({ protocol: 'mdns', to: mdns.ADDRESS_IPV4, ...question }).catch(reject);
        }
      }
    });

    if (speaks('mdns')) {
      askOnce({ protocol: 'mdns', to: mdns.ADDRESS_IPV4, name: mdns.ALL_SERVICES, type: mdns.TYPE_PTR }).catch(reject);
    }

    if (speaks('ssdp')) {
      askOnce({ protocol: 'ssdp', to: ssdp.ADDRESS_IPV4, name: ssdp.SEARCH_ALL, type: ssdp.METHOD_SEARCH }).catch(reject);
    }

    meetTheKnown().catch(reject);
  });

  this.emit('done', { topology: this.topology, asked: asked.size, answered: known.size });
}

export function teardown() {
  clearTimeout(this.timer);
  this.capture?.destroy();
}
