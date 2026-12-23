import { arp } from '#lib/index';

export const options = {
  description: 'Look up the MAC address of a local IPv4 host.',
  protocols: ['ipv4'],
  args: {
    target: { required: true },
    timeout: { default: 1000 },
  },
  events: {
    done: ['target', 'iface', 'mac', 'ms'],
  },
};

const elapsedMsSince = (startedAt) => {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
};

export default async function* arping(wire, { target, timeout }) {
  const request = await wire.packet().arp({ opcode: arp.WHO_HAS, protocolDst: target });
  const sentAt = process.hrtime.bigint();
  const answer = await wire.send(request).expect({ timeout });

  if (answer === null) {
    yield { event: 'done', target, iface: request.iface.name, mac: null, ms: null };
    return;
  }

  yield { event: 'done', target, iface: request.iface.name, mac: answer.layers.ARP.hardwareSrc, ms: elapsedMsSince(sentAt) };
}
