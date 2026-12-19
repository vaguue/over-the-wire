import { dns } from '#lib/index';
import { script, requiredOption, elapsedMsSince } from '#lib/scripts/script';

const DEFAULT_RESOLVER = '8.8.8.8';
const DEFAULT_TIMEOUT_MS = 2000;

const options = {
  protocols: ['ipv4'],
};

const dig = script('dig', options, async (running, wire, options) => {
  const name = requiredOption('dig', options, 'name');
  const { type = dns.TYPE_A, resolver = DEFAULT_RESOLVER, timeout = DEFAULT_TIMEOUT_MS } = options;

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
});

export { dig, options };
