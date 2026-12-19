import { arp } from '#lib/protocols';
import { Script, requiredOption, elapsedMsSince } from '#lib/scripts/script';

const DEFAULT_TIMEOUT_MS = 1000;

const work = async (running, wire, args) => {
  const target = requiredOption('arping', args, 'target');
  const { timeout = DEFAULT_TIMEOUT_MS } = args;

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
};

const options = {
  protocols: ['ipv4'],
};

const arping = (wire, args = {}) => {
  const running = new Script('arping');

  work(running, wire, args).catch((err) => {
    running.destroy(err);
  });

  return running;
};

export { options };
export default arping;
