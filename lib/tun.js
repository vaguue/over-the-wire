import { Duplex } from 'node:stream';

import bindings from '#lib/bindings';
import { Packet } from '#lib/packet';
import { PacketBuilder } from '#lib/packetBuilder';
import { LinkLayerType } from '#lib/enums';
import { installExpect } from '#lib/expect';
import { Tcpip } from '#lib/tcpip';

const VERSION_OF_IPV6 = 6;
const WHOLE_ADDRESS = 32;
const DEFAULT_MTU = 1500;

const linktypeOf = (buffer) => {
  return buffer[0] >> 4 === VERSION_OF_IPV6 ? LinkLayerType.LINKTYPE_IPV6 : LinkLayerType.LINKTYPE_IPV4;
};

const bytesOf = (chunk) => {
  if (chunk instanceof PacketBuilder) {
    return chunk.build().buffer;
  }

  if (chunk instanceof Packet) {
    return chunk.buffer;
  }

  if (Buffer.isBuffer(chunk) || ArrayBuffer.isView(chunk)) {
    return chunk;
  }

  throw new Error('Invalid argument - expected Packet | Buffer | TypedArray');
};

const deviceOptionsOf = ({ name, address, mtu }) => {
  const options = { mtu };

  if (name !== undefined && name !== null) {
    options.name = String(name);
  }

  if (address !== undefined && address !== null) {
    const [ip, prefixLength = WHOLE_ADDRESS] = String(address).split('/');

    options.address = ip;
    options.prefixLength = Number(prefixLength);

    if (!Number.isInteger(options.prefixLength) || options.prefixLength < 0 || options.prefixLength > WHOLE_ADDRESS) {
      throw new Error(`Not an IPv4 address with a prefix length: ${address}`);
    }
  }

  return options;
};

/**
 * A TUN device: a network interface whose other end is this process.
 * Every IP packet the system routes to the device is read here as a Packet,
 * every packet written here is received by the system as if it came from the network.
 * @class
 * @extends stream.Duplex
 */
class Tun extends Duplex {
  /**
   * @param {object} [options]
   * @param {string} [options.name] Name of the device. The system picks one when not given. On macOS it is utun and a number.
   * @param {string} [options.address] IPv4 address of the device with a prefix length, e.g. 198.18.0.1/15.
   * @param {number} [options.mtu=1500] Largest packet of the device.
   * @param {function} [options.open] Opens the system device, for a device that is not the system's.
   */
  constructor({ name, address, mtu = DEFAULT_MTU, open = (options) => new bindings.Tun(options) } = {}) {
    super({ objectMode: true });

    this.address = address ?? null;
    this.mtu = mtu;
    this.reading = false;
    this.dropped = 0;
    this.device = open(deviceOptionsOf({ name, address, mtu }));
    this.name = this.device.name;
  }

  deliver(buffer) {
    const packet = new Packet({ buffer, iface: { name: this.name, linktype: linktypeOf(buffer) } });

    if (!this.push(packet)) {
      this.device.stop();
      this.reading = false;
    }
  }

  _read() {
    if (this.reading || this.device === null) {
      return;
    }

    this.reading = true;

    this.device.start((buffer) => {
      this.deliver(buffer);
    }, (message) => {
      this.destroy(new Error(String(message)));
    });
  }

  _write(chunk, encoding, callback) {
    try {
      if (!this.device.write(bytesOf(chunk))) {
        this.dropped++;
      }
    }
    catch (err) {
      callback(err);
      return;
    }

    callback();
  }

  _destroy(err, callback) {
    this.device?.close();
    this.device = null;
    callback(err);
  }

  /**
   * Answer for every address routed to the device: accept TCP connections and receive UDP datagrams in this process.
   * @param {object} [options] Options of Tcpip.
   * @returns {Tcpip}
   */
  tcpip(options = {}) {
    return new Tcpip(this, { mtu: this.mtu, ...options });
  }

  get state() {
    return this.destroyed ? 'closed' : 'open';
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    const parts = [this.name];

    if (this.address !== null) {
      parts.push(this.address);
    }

    parts.push(this.state);

    return `<Tun ${parts.join(' | ')}>`;
  }
}

installExpect(Tun);

export { Tun };
export default { Tun };
