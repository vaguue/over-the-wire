import { DEFAULT_CONCURRENCY } from '#lib/addresses';
import { script } from '#lib/scripts/script';

const DEFAULT_TIMEOUT_MS = 1000;

const arpScan = script('arpScan', async (running, wire, { network, timeout = DEFAULT_TIMEOUT_MS, concurrency = DEFAULT_CONCURRENCY } = {}) => {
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
});

export { arpScan };
