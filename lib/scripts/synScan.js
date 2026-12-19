export const options = {
  protocols: ['ipv4'],
};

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

const answerFrom = async (wire, signal, { target, port, sourcePort, attempts, timeout }) => {
  for (let attempt = 1; attempt <= attempts && !signal.aborted; attempt++) {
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

export default async function* synScan(wire, { 0: firstArgument, target = firstArgument, ports = DEFAULT_PORTS, attempts = DEFAULT_ATTEMPTS, timeout = DEFAULT_TIMEOUT_MS }) {
  if (target === undefined) {
    throw new Error('synScan needs target: otw -s synScan 192.168.1.1 --ports 22,80');
  }

  const sourcePort = LOWEST_SOURCE_PORT + Math.floor(Math.random() * SOURCE_PORTS);
  const found = [];

  for (const port of listOf(ports)) {
    const answer = await answerFrom(wire, this.signal, { target, port, sourcePort, attempts, timeout });
    const result = { port, state: stateOf(answer) };

    found.push(result);
    yield { event: 'port', ...result };
  }

  yield { event: 'done', target, ports: found };
}
