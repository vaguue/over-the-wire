import { setTimeout } from 'node:timers/promises';

import { icmp } from '#lib/index';

export const options = {
  description: 'Measure round-trip time with ICMP echo requests.',
  protocols: ['ipv4'],
  args: {
    target: { required: true },
    count: { default: 4 },
    interval: { default: 1000 },
    timeout: { default: 1000 },
  },
  events: {
    reply: ['sequence', 'ms', 'timeToLive', 'bytes'],
    timeout: ['sequence'],
    done: ['target', 'transmitted', 'received'],
  },
};

const HIGHEST_IDENTIFIER = 0xffff;

const elapsedMsSince = (startedAt) => {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
};

export default async function* ping(wire, { target, count, interval, timeout }) {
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
