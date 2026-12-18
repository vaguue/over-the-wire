import fs from 'node:fs';
import { Writable } from 'node:stream';

import { createReadStream } from '#lib/pcapFile/index';
import { colorsWanted } from '#lib/cli/style';
import { InternetObserver } from '#lib/topology/internet';
import { BluetoothObserver } from '#lib/topology/bluetooth';
import { render } from '#lib/topology/render';
import { discover } from '#lib/topology/discover';

const DEFAULT_COLUMNS = 80;

const formatOf = (path) => {
  return path.endsWith('.pcapng') ? 'pcapng' : 'pcap';
};

const counted = (count, noun) => {
  return count === 1 ? `1 ${noun}` : `${count} ${noun}s`;
};

class Topology extends Writable {
  constructor() {
    super({ objectMode: true });

    this.internet = new InternetObserver();
    this.bluetooth = new BluetoothObserver();
    this.packets = 0;
    this.unreadable = 0;
  }

  observe(packet) {
    this.packets++;

    try {
      if (!this.internet.observe(packet)) {
        this.bluetooth.observe(packet);
      }
    }
    catch (err) {
      this.unreadable++;
    }

    return this;
  }

  _write(packet, encoding, written) {
    this.observe(packet);
    written();
  }

  picture() {
    const internet = this.internet.picture();
    const bluetooth = this.bluetooth.picture();

    return {
      devices: [...internet.devices, ...bluetooth.devices],
      links: [...internet.links, ...bluetooth.links],
    };
  }

  render({ columns = DEFAULT_COLUMNS, color = false, details = true } = {}) {
    return render(this.picture(), { columns, color, details });
  }

  display({ output = process.stdout, columns = output.columns ?? DEFAULT_COLUMNS, color = colorsWanted(output), details = true } = {}) {
    output.write(`${this.render({ columns, color, details })}\n`);
  }

  discover(wire, options) {
    return discover(wire, this, options);
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    const { devices, links } = this.picture();
    return `<Topology ${counted(devices.length, 'device')} | ${counted(links.length, 'link')} | ${counted(this.packets, 'packet')}>`;
  }
}

const packetsOf = (source) => {
  if (typeof source == 'string') {
    return fs.createReadStream(source).pipe(createReadStream({ format: formatOf(source) }));
  }

  return source;
};

const topology = () => {
  return new Topology();
};

topology.of = async (source) => {
  const built = new Topology();

  for await (const packet of packetsOf(source)) {
    built.observe(packet);
  }

  return built;
};

export { topology, Topology };
export default { topology, Topology };
