import { arp } from '#lib/protocols';
import { script, requiredOption, elapsedMsSince } from '#lib/scripts/script';

const DEFAULT_TIMEOUT_MS = 1000;

const arping = script('arping', async (running, wire, options) => {
  const target = requiredOption('arping', options, 'target');
  const { timeout = DEFAULT_TIMEOUT_MS } = options;

  const request = await wire.packet().arp({ opcode: arp.WHO_HAS, protocolDst: target });
  const sentAt = process.hrtime.bigint();
  const answer = await wire.send(request).expect({ timeout });

  if (answer === null) {
    running.end({ target, iface: request.iface.name, mac: null, ms: null });
    return;
  }

  const found = { target, iface: request.iface.name, mac: answer.layers.ARP.hardwareSrc, ms: elapsedMsSince(sentAt) };

  running.report('answer', found, answer);
  running.end(found);
});

export { arping };
