import { mdns } from '#lib/protocols';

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

const discover = async (wire, topology, { timeout = DEFAULT_DISCOVERY_MS, iface: requestedIface = null } = {}) => {
  const iface = requestedIface ?? await wire.defaultInterface();
  const capture = wire.system.openDevice({ iface, filter: `udp port ${mdns.PORT}` });
  const asked = new Set();
  const known = new Set();

  return new Promise((resolve, reject) => {
    let finished = false;

    const finish = (err) => {
      if (finished) {
        return;
      }

      finished = true;
      clearTimeout(timer);
      capture.destroy();

      if (err instanceof Error) {
        reject(err);
        return;
      }

      resolve({ topology, asked: asked.size, answered: known.size });
    };

    const ask = async (question) => {
      if (asked.has(keyOf(question)) || known.has(keyOf(question))) {
        return;
      }

      asked.add(keyOf(question));
      capture.write(await queryFor(wire, iface, question));
    };

    const timer = setTimeout(finish, timeout);

    capture.once('error', finish);

    capture.on('data', (packet) => {
      const message = packet.layers.MDNS;

      topology.observe(packet);

      if (message === undefined || message.qr !== 1) {
        return;
      }

      for (const record of [...(message.answers ?? []), ...(message.additional ?? [])]) {
        known.add(keyOf(record));
      }

      for (const question of questionsAfter(message)) {
        ask(question).catch(finish);
      }
    });

    ask({ name: mdns.ALL_SERVICES, type: mdns.TYPE_PTR }).catch(finish);
  });
};

export { discover, questionsAfter };
