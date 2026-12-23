import net from 'node:net';
import nodeDns from 'node:dns/promises';

import { icmp } from '#lib/index';

export const options = {
  description: 'Show each hop on the route to a host and its round-trip time.',
  protocols: ['ipv4'],
  args: {
    target: { required: true },
    maxHops: { default: 30 },
    timeout: { default: 1000 },
  },
  events: {
    hop: ['hop', 'address', 'ms'],
    done: ['target', 'hops', 'reached'],
  },
};

const HIGHEST_IDENTIFIER = 0xffff;
const IPV4 = 4;

const addressOf = async (host) => {
  if (net.isIP(host) !== 0) {
    return host;
  }

  const { address } = await nodeDns.lookup(host, { family: IPV4 });
  return address;
};

const elapsedMsSince = (startedAt) => {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
};

export default async function* traceroute(wire, { target: host, maxHops, timeout }) {
  const target = await addressOf(host);
  const id = Math.floor(Math.random() * HIGHEST_IDENTIFIER);
  const hops = [];
  let reached = false;

  for (let timeToLive = 1; timeToLive <= maxHops && !reached && !this.signal.aborted; timeToLive++) {
    const probe = await wire.packet()
      .ipv4({ dst: target, timeToLive })
      .icmp({ type: icmp.ECHO_REQUEST, id, sequence: timeToLive });

    const addressedToUs = wire.filter()
      .ipv4({ dst: probe.layers.IPv4.src })
      .icmp({ type: [icmp.ECHO_REPLY, icmp.TIME_EXCEEDED] });

    const sentAt = process.hrtime.bigint();
    const answer = await wire.send(probe).expect(addressedToUs, { timeout });

    const hop = answer === null
      ? { hop: timeToLive, address: null, ms: null }
      : { hop: timeToLive, address: answer.layers.IPv4.src, ms: elapsedMsSince(sentAt) };

    reached = answer !== null && answer.layers.ICMP.type === icmp.ECHO_REPLY;
    hops.push(hop);
    yield { event: 'hop', ...hop };
  }

  yield { event: 'done', target, hops, reached };
}
