import { Script, requiredOption } from '#lib/scripts/script';

const DEFAULT_PORTS = [22, 80, 443];
const DEFAULT_ATTEMPTS = 2;
const DEFAULT_TIMEOUT_MS = 1000;
const LOWEST_SOURCE_PORT = 40000;
const SOURCE_PORTS = 20000;
const HIGHEST_SEQUENCE = 0xffffffff;

const OPEN = 'open';
const CLOSED = 'closed';
const FILTERED = 'filtered';
const UNEXPECTED = 'unexpected';

const listOf = (ports) => {
  return Array.isArray(ports) ? ports : String(ports).split(',').map(Number);
};

const stateOf = (answer) => {
  if (answer === null) {
    return FILTERED;
  }

  const { syn, ack, rst } = answer.layers.TCP?.flags ?? {};

  if (syn && ack) {
    return OPEN;
  }

  if (rst) {
    return CLOSED;
  }

  return UNEXPECTED;
};

const work = async (running, wire, args) => {
  const target = requiredOption('synScan', args, 'target');
  const { ports = DEFAULT_PORTS, attempts = DEFAULT_ATTEMPTS, timeout = DEFAULT_TIMEOUT_MS } = args;

  const sourcePort = LOWEST_SOURCE_PORT + Math.floor(Math.random() * SOURCE_PORTS);
  const found = [];

  const probe = async (port) => {
    for (let attempt = 1; attempt <= attempts && !running.destroyed; attempt++) {
      const syn = await wire.packet()
        .ipv4({ dst: target })
        .tcp({ src: sourcePort, dst: port, seq: Math.floor(Math.random() * HIGHEST_SEQUENCE), flags: { syn: 1 } });

      const response = wire.filter()
        .ipv4({ src: syn.layers.IPv4.dst })
        .tcp({ src: port, dst: sourcePort });

      const answer = await wire.send(syn).expect(response, { timeout });

      if (answer !== null) {
        return answer;
      }
    }

    return null;
  };

  for (const port of listOf(ports)) {
    if (running.destroyed) {
      return;
    }

    const answer = await probe(port);
    const result = { port, state: stateOf(answer) };

    found.push(result);
    running.report('port', result, answer);
  }

  running.end({ target, ports: found });
};

const options = {
  protocols: ['ipv4'],
};

const synScan = (wire, args = {}) => {
  const running = new Script('synScan');

  work(running, wire, args).catch((err) => {
    running.destroy(err);
  });

  return running;
};

export { options, OPEN, CLOSED, FILTERED, UNEXPECTED };
export default synScan;
