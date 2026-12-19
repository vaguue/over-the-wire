import { icmp } from '#lib/index';
import { script, requiredOption, elapsedMsSince } from '#lib/scripts/script';

const DEFAULT_COUNT = 4;
const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_TIMEOUT_MS = 1000;
const HIGHEST_IDENTIFIER = 0xffff;

const options = {
  protocols: ['ipv4'],
};

const ping = script('ping', options, async (running, wire, options) => {
  const target = requiredOption('ping', options, 'target');
  const { count = DEFAULT_COUNT, interval = DEFAULT_INTERVAL_MS, timeout = DEFAULT_TIMEOUT_MS } = options;

  const id = Math.floor(Math.random() * HIGHEST_IDENTIFIER);
  let transmitted = 0;
  let received = 0;

  for (let sequence = 1; sequence <= count && !running.destroyed; sequence++) {
    const request = await wire.packet()
      .ipv4({ dst: target })
      .icmp({ type: icmp.ECHO_REQUEST, id, sequence });

    const sentAt = process.hrtime.bigint();
    const answer = await wire.send(request).expect({ timeout });
    const ms = elapsedMsSince(sentAt);

    transmitted++;

    if (answer === null || answer.layers.ICMP?.type !== icmp.ECHO_REPLY) {
      running.report('timeout', { sequence });
    }
    else {
      const { timeToLive, totalLength, length: headerLength } = answer.layers.IPv4;

      received++;
      running.report('reply', { sequence, ms, timeToLive, bytes: totalLength - headerLength }, answer);
    }

    if (sequence < count) {
      await running.sleep(Math.max(0, interval - ms));
    }
  }

  running.end({ target, transmitted, received });
});

export { ping, options };
