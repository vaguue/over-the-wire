export const options = {
  description: 'Find hosts on a local subnet using ARP.',
  protocols: ['ipv4'],
  args: {
    network: {},
    timeout: { default: 1000 },
    concurrency: {},
  },
  events: {
    host: ['address', 'mac'],
    done: ['hosts'],
  },
};

export default async function arpScan(wire, { network, timeout, concurrency }) {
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
