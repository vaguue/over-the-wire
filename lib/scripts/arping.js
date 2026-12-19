import { arp } from '#lib/protocols';

export const options = {
  protocols: ['ipv4'],
};

const DEFAULT_TIMEOUT_MS = 1000;

const elapsedMsSince = (startedAt) => {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
};

export default async function* arping(wire, { 0: firstArgument, target = firstArgument, timeout = DEFAULT_TIMEOUT_MS }) {
  if (target === undefined) {
    throw new Error('arping needs target: otw -s arping 192.168.1.1');
  }

  const request = await wire.packet().arp({ opcode: arp.WHO_HAS, protocolDst: target });
  const sentAt = process.hrtime.bigint();
  const answer = await wire.send(request).expect({ timeout });

  if (answer === null) {
    yield { event: 'done', target, iface: request.iface.name, mac: null, ms: null };
    return;
  }

  yield { event: 'done', target, iface: request.iface.name, mac: answer.layers.ARP.hardwareSrc, ms: elapsedMsSince(sentAt) };
}
