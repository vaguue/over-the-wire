import { mdns } from '#lib/protocols';
import { Topology } from '#lib/topology/index';

const DEFAULT_DISCOVERY_MS = 3000;
const SERVICE_NAME = /\._(tcp|udp)\.local$/;

const keyOf = ({ name, type }) => {
  return `${type} ${name}`;
};

export const options = {
  protocols: ['ipv4'],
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

const queryFor = (wire, iface, question) => {
  return wire.packet({ iface })
    .ipv4({ dst: mdns.ADDRESS_IPV4, timeToLive: mdns.HOP_LIMIT })
    .udp({ src: mdns.PORT, dst: mdns.PORT })
    .mdns({ questions: [question] });
};

export async function setup(wire, { iface = null, topology = wire.topology ?? new Topology() }) {
  this.iface = iface ?? await wire.defaultInterface();
  this.topology = topology;
  this.capture = wire.system.openDevice({ iface: this.iface, filter: `udp port ${mdns.PORT}` });
}

export default async function discovery(wire, { timeout = DEFAULT_DISCOVERY_MS }) {
  const asked = new Set();
  const known = new Set();

  const askOnce = async (question) => {
    if (asked.has(keyOf(question)) || known.has(keyOf(question))) {
      return;
    }

    asked.add(keyOf(question));

    const query = await queryFor(wire, this.iface, question);

    if (this.capture.destroyed) {
      return;
    }

    this.capture.write(query);
    this.emit('question', question);
  };

  await new Promise((resolve, reject) => {
    this.timer = setTimeout(resolve, timeout);
    this.capture.once('close', resolve);
    this.capture.once('error', reject);

    this.capture.on('data', (packet) => {
      const message = packet.layers.MDNS;

      this.topology.observe(packet);

      if (message === undefined || message.qr !== 1) {
        return;
      }

      for (const record of [...(message.answers ?? []), ...(message.additional ?? [])]) {
        if (!known.has(keyOf(record))) {
          known.add(keyOf(record));
          this.emit('answer', { record, packet });
        }
      }

      for (const question of questionsAfter(message)) {
        askOnce(question).catch(reject);
      }
    });

    askOnce({ name: mdns.ALL_SERVICES, type: mdns.TYPE_PTR }).catch(reject);
  });

  this.emit('done', { topology: this.topology, asked: asked.size, answered: known.size });
}

export function teardown() {
  clearTimeout(this.timer);
  this.capture?.destroy();
}
