import { dns } from '#lib/protocols';
import { Script, requiredOption, elapsedMsSince } from '#lib/scripts/script';

const DEFAULT_RESOLVER = '8.8.8.8';
const DEFAULT_TIMEOUT_MS = 2000;

const work = async (running, wire, args) => {
  const name = requiredOption('dig', args, 'name');
  const { type = dns.TYPE_A, resolver = DEFAULT_RESOLVER, timeout = DEFAULT_TIMEOUT_MS } = args;

  const query = await wire.packet()
    .ipv4({ dst: resolver })
    .udp()
    .dns({ questions: [{ name, type }] });

  const sentAt = process.hrtime.bigint();
  const answer = await wire.send(query).expect({ timeout });
  const response = answer?.layers.DNS;

  if (response === undefined) {
    running.end({ name, resolver, rcode: null, answers: [], ms: null });
    return;
  }

  for (const record of response.answers) {
    running.report('answer', record, answer);
  }

  running.end({ name, resolver, rcode: response.rcode, answers: response.answers, ms: elapsedMsSince(sentAt) });
};

const options = {
  protocols: ['ipv4'],
};

const dig = (wire, args = {}) => {
  const running = new Script('dig');

  work(running, wire, args).catch((err) => {
    running.destroy(err);
  });

  return running;
};

export { options };
export default dig;
