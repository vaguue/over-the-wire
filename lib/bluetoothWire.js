import { Wire } from '#lib/wire';
import { bluetoothSocketsOf, ANY_ADDRESS } from '#lib/bluetoothSockets';
import { Commands } from '#lib/layers/HCICommand';
import { addressToString } from '#lib/layers/bluetooth';

const ADAPTER_PATTERN = /^(?:hci|bluetooth)(\d+)$/;
const ADDRESS_TIMEOUT_MS = 2000;
const ADDRESS_LENGTH = 6;
const COMMAND_SUCCEEDED = 0;

const limitations = {
  linux: {
    capture: null,
    send: null,
  },
  darwin: {
    capture: 'macOS gives applications no access to HCI: there is no capture device for Bluetooth. Record with PacketLogger and read the file.',
    send: 'macOS gives applications no access to HCI: only CoreBluetooth can talk to a device.',
  },
  win32: {
    capture: 'Windows has no capture device for Bluetooth: Npcap does not see the Bluetooth stack.',
    send: 'Windows has no HCI sockets: only its own Bluetooth APIs can talk to a device.',
  },
};

const unsupportedEverywhereElse = {
  capture: 'Bluetooth capture is only available on Linux.',
  send: 'Sending Bluetooth packets is not available on this system.',
};

const notSupported = (message) => {
  const err = new Error(message);
  err.code = 'ENOTSUPPORTED';
  return err;
};

const adapterNumber = (iface) => {
  const [, number] = (iface ?? '').match(ADAPTER_PATTERN) ?? [];
  return number;
};

const captureDeviceOf = (iface) => {
  const number = adapterNumber(iface);
  return number === undefined ? iface : `bluetooth${number}`;
};

class BluetoothWire extends Wire {
  static claims(iface) {
    return adapterNumber(iface) !== undefined;
  }

  constructor({ iface = null, ...options } = {}) {
    const number = adapterNumber(iface ?? Wire.defaults.iface ?? 'bluetooth0');

    super({ ...options, iface: `bluetooth${number}` });

    this.adapter = `hci${number}`;
    this.limitations = limitations[this.system.platform] ?? unsupportedEverywhereElse;
    this.controller = null;
    this.addressOfTheAdapter = null;
  }

  socketKinds() {
    return bluetoothSocketsOf(this);
  }

  get speaks() {
    return ['bluetooth'];
  }

  supports(operation) {
    if (this.limitations[operation] !== null) {
      return false;
    }

    return operation === 'capture' || this.socket().supports();
  }

  async defaultInterface() {
    return this.iface;
  }

  async capture(filterOrOptions = {}) {
    if (!this.supports('capture')) {
      throw notSupported(this.limitations.capture);
    }

    try {
      return await super.capture(filterOrOptions);
    }
    catch (err) {
      if (err.code === 'ENOTEXPRESSIBLE') {
        throw err;
      }

      const noDevice = new Error(`No capture device ${this.iface}: ${err.message}. Either the adapter ${this.adapter} is absent or this libpcap has no Bluetooth support.`);
      noDevice.code = 'ENODEVICE';
      throw noDevice;
    }
  }

  async deviceFor() {
    if (this.limitations.send !== null) {
      throw notSupported(this.limitations.send);
    }

    if (this.controller === null) {
      this.controller = this.socket().raw().hci().exec().then(stream => this.remembered(stream, this.adapter));

      this.controller.then((stream) => {
        stream.once('close', () => {
          this.controller = null;
        });
      }, () => {
        this.controller = null;
      });
    }

    return this.controller;
  }

  async askTheAdapterForItsAddress() {
    const command = this.packet().hci().hcicommand({ opcode: Commands.READ_BD_ADDR });

    const answer = await this.send(command).expect((packet) => {
      return packet.layers.HCIEvent?.commandOpcode === Commands.READ_BD_ADDR;
    }, { timeout: ADDRESS_TIMEOUT_MS });

    const [status, ...address] = answer?.layers.HCIEvent.returnParameters ?? [];

    if (status !== COMMAND_SUCCEEDED || address.length < ADDRESS_LENGTH) {
      return ANY_ADDRESS;
    }

    return addressToString(address.slice(0, ADDRESS_LENGTH));
  }

  adapterAddress() {
    if (this.addressOfTheAdapter === null) {
      this.addressOfTheAdapter = this.askTheAdapterForItsAddress();

      this.addressOfTheAdapter.catch(() => {
        this.addressOfTheAdapter = null;
      });
    }

    return this.addressOfTheAdapter;
  }

  subnet() {
    throw notSupported('A Bluetooth adapter has no network of addresses to list.');
  }

  async mac() {
    throw notSupported('The address of a Bluetooth adapter is not a MAC address of a network interface: it cannot be read or changed this way.');
  }

  async changeMac() {
    throw notSupported('The address of a Bluetooth adapter cannot be changed this way.');
  }

  async restoreMac() {
    throw notSupported('The address of a Bluetooth adapter cannot be changed this way.');
  }

  close() {
    this.controller = null;
    this.addressOfTheAdapter = null;
    return super.close();
  }
}

Wire.kinds.push(BluetoothWire);

export { BluetoothWire, captureDeviceOf };
export default { BluetoothWire };
