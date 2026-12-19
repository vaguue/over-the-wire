import net from 'node:net';
import nodeDns from 'node:dns/promises';

import { icmp } from '#lib/protocols';
import { Script, requiredOption, elapsedMsSince } from '#lib/scripts/script';

const DEFAULT_MAX_HOPS = 30;
const DEFAULT_TIMEOUT_MS = 1000;
const HIGHEST_IDENTIFIER = 0xffff;
const IPV4 = 4;

const addressOf = async (host) => {
  if (net.isIP(host) !== 0) {
    return host;
  }

  const { address } = await nodeDns.lookup(host, { family: IPV4 });
  return address;
};

const work = async (running, wire, args) => {
  const host = requiredOption('traceroute', args, 'target');
  const { maxHops = DEFAULT_MAX_HOPS, timeout = DEFAULT_TIMEOUT_MS } = args;

  const target = await addressOf(host);
  const id = Math.floor(Math.random() * HIGHEST_IDENTIFIER);
  const hops = [];
  let reached = false;

  for (let timeToLive = 1; timeToLive <= maxHops && !reached && !running.destroyed; timeToLive++) {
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
    running.report('hop', hop, answer);
  }

  running.end({ target, hops, reached });
};

const options = {
  protocols: ['ipv4'],
};

const traceroute = (wire, args = {}) => {
  const running = new Script('traceroute');

  work(running, wire, args).catch((err) => {
    running.destroy(err);
  });

  return running;
};

export { options };
export default traceroute;
