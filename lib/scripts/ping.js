import { setTimeout } from 'node:timers/promises';

import { icmp } from '#lib/protocols';

export const options = {
  protocols: ['ipv4'],
};

const DEFAULT_COUNT = 4;
const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_TIMEOUT_MS = 1000;
const HIGHEST_IDENTIFIER = 0xffff;

const elapsedMsSince = (startedAt) => {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
};

export default async function* ping(wire, { 0: firstArgument, target = firstArgument, count = DEFAULT_COUNT, interval = DEFAULT_INTERVAL_MS, timeout = DEFAULT_TIMEOUT_MS }) {
  if (target === undefined) {
    throw new Error('ping needs target: otw -s ping 192.168.1.1');
  }

  const id = Math.floor(Math.random() * HIGHEST_IDENTIFIER);
  let transmitted = 0;
  let received = 0;

  for (let sequence = 1; sequence <= count && !this.signal.aborted; sequence++) {
    const request = await wire.packet()
      .ipv4({ dst: target })
      .icmp({ type: icmp.ECHO_REQUEST, id, sequence });

    const sentAt = process.hrtime.bigint();
    const answer = await wire.send(request).expect({ timeout });
    const ms = elapsedMsSince(sentAt);

    transmitted++;

    if (answer === null || answer.layers.ICMP?.type !== icmp.ECHO_REPLY) {
      yield { event: 'timeout', sequence };
    }
    else {
      const { timeToLive, totalLength, length: headerLength } = answer.layers.IPv4;

      received++;
      yield { event: 'reply', sequence, ms, timeToLive, bytes: totalLength - headerLength };
    }

    if (sequence < count) {
      await setTimeout(Math.max(0, interval - ms), undefined, { signal: this.signal });
    }
  }

  yield { event: 'done', target, transmitted, received };
}
