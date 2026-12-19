import { DEFAULT_CONCURRENCY } from '#lib/addresses';

export const options = {
  protocols: ['ipv4'],
};

const DEFAULT_TIMEOUT_MS = 1000;

export default async function arpScan(wire, { 0: firstArgument, network = firstArgument, timeout = DEFAULT_TIMEOUT_MS, concurrency = DEFAULT_CONCURRENCY }) {
  const hosts = [];

  await wire.subnet(network).mapAsync(async (target) => {
    if (this.signal.aborted) {
      return;
    }

    const request = await wire.packet().arp({ protocolDst: target });
    const answer = await wire.send(request).expect({ timeout });

    if (answer === null) {
      return;
    }

    const host = { address: answer.layers.ARP.protocolSrc, mac: answer.layers.ARP.hardwareSrc };

    hosts.push(host);
    this.emit('host', host);
  }, { concurrency });

  this.emit('done', { hosts });
}
