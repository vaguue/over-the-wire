import { dns } from '#lib/index';

export const options = {
  description: 'Query a DNS resolver for records of a given name and type.',
  protocols: ['ipv4'],
  args: {
    name: { required: true },
    type: { default: dns.TYPE_A },
    resolver: { default: '8.8.8.8' },
    timeout: { default: 2000 },
  },
  events: {
    answer: ['record'],
    done: ['name', 'resolver', 'rcode', 'answers', 'ms'],
  },
};

const elapsedMsSince = (startedAt) => {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
};

export default async function* dig(wire, { name, type, resolver, timeout }) {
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
