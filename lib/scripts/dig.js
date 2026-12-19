import { dns } from '#lib/protocols';

export const options = {
  protocols: ['ipv4'],
};

const DEFAULT_RESOLVER = '8.8.8.8';
const DEFAULT_TIMEOUT_MS = 2000;

const elapsedMsSince = (startedAt) => {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
};

export default async function* dig(wire, { 0: firstArgument, name = firstArgument, type = dns.TYPE_A, resolver = DEFAULT_RESOLVER, timeout = DEFAULT_TIMEOUT_MS }) {
  if (name === undefined) {
    throw new Error('dig needs name: otw -f dig example.com');
  }

  const query = await wire.packet()
    .ipv4({ dst: resolver })
    .udp()
    .dns({ questions: [{ name, type }] });

  const sentAt = process.hrtime.bigint();
  const answer = await wire.send(query).expect({ timeout });
  const response = answer?.layers.DNS;

  if (response === undefined) {
    yield { event: 'done', name, resolver, rcode: null, answers: [], ms: null };
    return;
  }

  for (const record of response.answers) {
    yield { event: 'answer', record };
  }

  yield { event: 'done', name, resolver, rcode: response.rcode, answers: response.answers, ms: elapsedMsSince(sentAt) };
}
