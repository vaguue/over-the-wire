import { mdns } from '#lib/protocols';
import { Topology } from '#lib/topology/index';
import { Script } from '#lib/scripts/script';

const DEFAULT_DISCOVERY_MS = 3000;
const SERVICE_NAME = /\._(tcp|udp)\.local$/;

const keyOf = ({ name, type }) => {
  return `${type} ${name}`;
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

const ask = async (running, wire, { timeout = DEFAULT_DISCOVERY_MS, iface: requestedIface = null, topology = wire.topology ?? new Topology() } = {}) => {
  const iface = requestedIface ?? await wire.defaultInterface();

  if (running.destroyed) {
    return;
  }

  const capture = wire.system.openDevice({ iface, filter: `udp port ${mdns.PORT}` });
  const asked = new Set();
  const known = new Set();

  const askOnce = async (question) => {
    if (asked.has(keyOf(question)) || known.has(keyOf(question))) {
      return;
    }

    asked.add(keyOf(question));

    const query = await queryFor(wire, iface, question);

    if (running.destroyed) {
      return;
    }

    capture.write(query);
    running.report('question', question);
  };

  const failed = (err) => {
    running.destroy(err);
  };

  const timer = setTimeout(() => {
    running.end({ topology, asked: asked.size, answered: known.size });
  }, timeout);

  running.onDestroy(() => {
    clearTimeout(timer);
    capture.destroy();
  });

  capture.once('error', failed);

  capture.on('data', (packet) => {
    const message = packet.layers.MDNS;

    topology.observe(packet);

    if (message === undefined || message.qr !== 1) {
      return;
    }

    for (const record of [...(message.answers ?? []), ...(message.additional ?? [])]) {
      if (!known.has(keyOf(record))) {
        known.add(keyOf(record));
        running.report('answer', record, packet);
      }
    }

    for (const question of questionsAfter(message)) {
      askOnce(question).catch(failed);
    }
  });

  await askOnce({ name: mdns.ALL_SERVICES, type: mdns.TYPE_PTR });
};

const options = {
  protocols: ['ipv4'],
};

const discovery = (wire, args = {}) => {
  const running = new Script('discovery');

  ask(running, wire, args).catch((err) => {
    running.destroy(err);
  });

  return running;
};

export { options, questionsAfter };
export default discovery;
