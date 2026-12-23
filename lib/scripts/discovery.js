import { mdns, Topology } from '#lib/index';

const SERVICE_NAME = /\._(tcp|udp)\.local$/;

const keyOf = ({ name, type }) => {
  return `${type} ${name}`;
};

export const options = {
  description: 'Discover services advertised on the local network using mDNS.',
  protocols: ['ipv4'],
  args: {
    timeout: { default: 3000 },
    topology: {},
  },
  events: {
    question: ['name', 'type'],
    answer: ['record'],
    done: ['topology', 'asked', 'answered'],
  },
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

const queryFor = (wire, question) => {
  return wire.packet()
    .ipv4({ dst: mdns.ADDRESS_IPV4, timeToLive: mdns.HOP_LIMIT })
    .udp({ src: mdns.PORT, dst: mdns.PORT })
    .mdns({ questions: [question] });
};

export async function setup(wire, { topology = wire.topology ?? new Topology() }) {
  const seenByTheWire = topology === wire.topology && !wire.rememberedInterfaces.has(await wire.defaultInterface());

  this.topology = topology;
  this.observes = !seenByTheWire;
  this.capture = await wire.capture(wire.filter().udp({ port: mdns.PORT }));
}

export default async function discovery(wire, { timeout }) {
  const asked = new Set();
  const known = new Set();

  const askOnce = async (question) => {
    if (asked.has(keyOf(question)) || known.has(keyOf(question))) {
      return;
    }

    asked.add(keyOf(question));

    const query = await queryFor(wire, question);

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

      if (this.observes) {
        this.topology.observe(packet);
      }

      if (message === undefined || message.qr !== 1) {
        return;
      }

      for (const record of [...(message.answers ?? []), ...(message.additional ?? [])]) {
        if (!known.has(keyOf(record))) {
          known.add(keyOf(record));
          this.emit('answer', { record });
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
