import { DEFAULT_CONCURRENCY } from '#lib/addresses';
import { Script } from '#lib/scripts/script';

const DEFAULT_TIMEOUT_MS = 1000;

const work = async (running, wire, { network, timeout = DEFAULT_TIMEOUT_MS, concurrency = DEFAULT_CONCURRENCY } = {}) => {
  const hosts = [];

  await wire.subnet(network).mapAsync(async (target) => {
    if (running.destroyed) {
      return;
    }

    const request = await wire.packet().arp({ protocolDst: target });
    const answer = await wire.send(request).expect({ timeout });

    if (answer === null) {
      return;
    }

    const host = { address: answer.layers.ARP.protocolSrc, mac: answer.layers.ARP.hardwareSrc };

    hosts.push(host);
    running.report('host', host, answer);
  }, { concurrency });

  running.end({ hosts });
};

const options = {
  protocols: ['ipv4'],
};

const arpScan = (wire, args = {}) => {
  const running = new Script('arpScan');

  work(running, wire, args).catch((err) => {
    running.destroy(err);
  });

  return running;
};

export { options };
export default arpScan;
