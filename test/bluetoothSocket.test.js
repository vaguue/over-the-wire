import { strict as assert } from 'node:assert';
import test from 'node:test';
import { Duplex } from 'node:stream';

import otw, { Packet, LinkLayerType, hci, hcicommand, hcievent, att, l2cap } from '#lib/index';
import socketModule from '#lib/socket';
import { installExpect } from '#lib/expect';
import { encodeHciFilter, encodeSecurity } from '#lib/bluetoothSockets';

const { SockAddr } = socketModule;

const linuxConstants = {
  ...socketModule,
  AF_BLUETOOTH: 31,
  SOCK_RAW: 3,
  SOCK_SEQPACKET: 5,
  BTPROTO_L2CAP: 0,
  BTPROTO_HCI: 1,
  SOL_HCI: 0,
  HCI_FILTER: 2,
  SOL_BLUETOOTH: 274,
  BT_SECURITY: 4,
  HCI_CHANNEL_RAW: 0,
  HCI_CHANNEL_USER: 1,
  HCI_CHANNEL_MONITOR: 2,
  HCI_CHANNEL_CONTROL: 3,
  HCI_DEV_NONE: 0xffff,
  BDADDR_BREDR: 0,
  BDADDR_LE_PUBLIC: 1,
  BDADDR_LE_RANDOM: 2,
};

const ADAPTER_ADDRESS = '00:aa:01:00:00:02';
const PEER_ADDRESS = '11:22:33:44:55:66';
const EVERYTHING_PASSES = 'ffffffffffffffffffffffff00000000';

const hex = (text) => {
  return Buffer.from(text.replace(/\s+/g, ''), 'hex');
};

const READ_BD_ADDR_ANSWER = hex('04 0e 0a 01 09 10 00 02 00 00 01 aa 00');

class AdapterStandIn extends Duplex {
  constructor(options, answers) {
    super({ objectMode: true });

    this.options = options;
    this.answers = answers;
    this.written = [];
    this.optionsSet = [];
    this.boundTo = null;
    this.connectedTo = null;
    this.established = Promise.resolve(this);

    this.socket = {
      setsockopt: (level, name, value) => {
        this.optionsSet.push({ level, name, value: Buffer.isBuffer(value) ? value.toString('hex') : value });
      },
      fcntl: () => 0,
    };
  }

  bind(address) {
    this.boundTo = this.options.addressing.encode(address).toBuffer().toString('hex');
    return this;
  }

  connect(address) {
    this.connectedTo = this.options.addressing.encode(address).toBuffer().toString('hex');
    return this;
  }

  _read() {}

  _write(chunk, encoding, callback) {
    const bytes = chunk.buffer;
    this.written.push(bytes.toString('hex'));
    callback();

    for (const answer of this.answers(bytes)) {
      this.push(new Packet({ buffer: answer, iface: this.options.delivers }));
    }
  }
}

installExpect(AdapterStandIn);

const linuxWithAnAdapter = (iface = 'hci2') => {
  const opened = [];

  const answers = (bytes) => {
    return bytes.equals(hex('01 09 10 00')) ? [READ_BD_ADDR_ANSWER] : [];
  };

  const wire = otw({
    iface,
    system: {
      platform: 'linux',
      socketConstants: linuxConstants,
      probeSocket: () => null,
      openSocket: (options) => {
        const stream = new AdapterStandIn(options, answers);
        opened.push(stream);
        return stream;
      },
    },
  });

  return { wire, opened };
};

test('a Bluetooth wire describes the sockets of its adapter', () => {
  const { wire } = linuxWithAnAdapter();
  const description = wire.socket();

  assert.equal(String(description), 'bluetooth raw hci');
  assert.equal(String(wire.socket().seqpacket().l2cap()), 'bluetooth seqpacket l2cap');
  assert.equal(description.inet, undefined);
  assert.equal(description.icmp, undefined);
  assert.equal(typeof description.filter, 'function');
  assert.equal(otw().socket().hci, undefined);
  assert.equal(wire.sockets.BTPROTO_HCI, 1);
  assert.equal(wire.socketCatalogue.title, 'Sockets of the Bluetooth adapter hci2');
  assert.ok(wire.supports('send'));
});

test('an HCI socket is bound to the adapter of the wire and lets every packet through', async () => {
  const { wire, opened } = linuxWithAnAdapter();
  const controller = await wire.socket().raw().hci();

  assert.equal(opened.length, 1);
  assert.equal(controller.options.domain, 31);
  assert.equal(controller.options.type, 3);
  assert.equal(controller.options.protocol, 1);
  assert.deepEqual(controller.options.delivers, { linktype: LinkLayerType.LINKTYPE_BLUETOOTH_HCI_H4 });
  assert.equal(controller.options.addressing.destinationRequired, false);
  assert.equal(controller.boundTo, '1f0002000000');
  assert.deepEqual(controller.optionsSet, [{ level: 0, name: 2, value: EVERYTHING_PASSES }]);
  assert.deepEqual(controller.unsupported, []);

  const monitor = await wire.socket().raw().hci().bind({ adapter: null, channel: 'monitor' });

  assert.equal(monitor.boundTo, '1f00ffff0200');
  assert.deepEqual(monitor.options.addressing.decode(new SockAddr({ raw: hex('1f00 0100 0100') })), { adapter: 'hci1', channel: 'user' });
});

test('the filter of an HCI socket names the packet types and events that pass', async () => {
  const onlyAdvertising = encodeHciFilter({ types: [hci.TYPE_EVENT], events: [hcievent.COMMAND_COMPLETE, hcievent.LE_META] });

  assert.deepEqual(onlyAdvertising, hex('10000000 00400000 00000040 0000 0000'));
  assert.deepEqual(encodeHciFilter(true), hex(EVERYTHING_PASSES));
  assert.deepEqual(encodeHciFilter({ types: [hci.TYPE_COMMAND], opcode: hcicommand.RESET }), hex('02000000 ffffffff ffffffff 030c 0000'));

  const { wire } = linuxWithAnAdapter();
  const controller = await wire.socket().raw().hci().filter({ types: [hci.TYPE_EVENT], events: [hcievent.LE_META] });

  assert.deepEqual(controller.optionsSet, [{ level: 0, name: 2, value: '10000000000000000000004000000000' }]);
});

test('wire.send writes to the adapter through one HCI socket and expect reads its answer', async () => {
  const { wire, opened } = linuxWithAnAdapter();

  const answer = await wire.send(wire.packet().hci().hcicommand({ opcode: hcicommand.READ_BD_ADDR })).expect(wire.filter().hcievent({ commandOpcode: hcicommand.READ_BD_ADDR }));

  assert.equal(answer.layers.HCIEvent.codeName, 'COMMAND_COMPLETE');

  await wire.send(wire.packet().hci().hcicommand({ opcode: hcicommand.LE_SET_SCAN_ENABLE, parameters: [1, 0] }));

  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0].written, ['01091000', '010c20020100']);
  assert.equal(await wire.adapterAddress(), ADAPTER_ADDRESS);

  wire.close();

  assert.ok(opened[0].destroyed);
});

test('an L2CAP socket is bound to the address of the adapter before it connects', async () => {
  const { wire, opened } = linuxWithAnAdapter();
  const device = await wire.socket().seqpacket().l2cap().security('medium').connect({ address: PEER_ADDRESS, addressType: 'random', cid: l2cap.CID_ATT });
  const controller = opened.find(({ options }) => options.protocol === linuxConstants.BTPROTO_HCI);

  assert.equal(opened.length, 2);
  assert.deepEqual(controller.written, ['01091000']);
  assert.equal(device.options.type, 5);
  assert.equal(device.options.protocol, 0);
  assert.equal(device.boundTo, '1f00 0000 020000 01aa00 0400 01 00'.replace(/ /g, ''));
  assert.equal(device.connectedTo, '1f00 0000 665544 332211 0400 02 00'.replace(/ /g, ''));
  assert.deepEqual(device.optionsSet, [{ level: 274, name: 4, value: '0200' }]);
  assert.deepEqual(device.options.delivers, { linktype: LinkLayerType.LINKTYPE_USER0, startsAt: 'ATT' });

  const read = new Packet({ buffer: hex('0b 6f 74 77'), iface: device.options.delivers });

  assert.equal(read.layers.ATT.opcode, att.READ_RESPONSE);
  assert.equal(read.layers.ATT.value.toString(), 'otw');

  const peer = device.options.addressing.decode(new SockAddr({ raw: hex('1f00 2500 665544332211 0000 00 00') }));

  assert.deepEqual(peer, { address: PEER_ADDRESS, addressType: 'classic', cid: 0, psm: 0x25 });

  const explicit = await wire.socket().seqpacket().l2cap().bind({ addressType: 'public', cid: l2cap.CID_ATT });

  assert.equal(explicit.boundTo, '1f00 0000 000000000000 0400 01 00'.replace(/ /g, ''));
  assert.deepEqual(explicit.options.delivers, { linktype: LinkLayerType.LINKTYPE_USER0, startsAt: 'ATT' });
  assert.throws(() => encodeSecurity('paranoid'), /Unknown security level/);
});

test('where the system has no Bluetooth sockets the wire says so with a reason', async () => {
  const withoutBluetoothInTheKernel = otw({
    iface: 'hci0',
    system: {
      platform: 'linux',
      socketConstants: linuxConstants,
      probeSocket: () => 'Address family not supported by protocol',
    },
  });

  assert.equal(withoutBluetoothInTheKernel.supports('send'), false);
  assert.deepEqual(withoutBluetoothInTheKernel.socket().raw().hci().availability(), { available: false, reason: 'Address family not supported by protocol' });

  const constantsOfAnotherSystem = Object.fromEntries(Object.entries(linuxConstants).filter(([name]) => !/BLUETOOTH|BTPROTO|HCI|BDADDR|BT_/.test(name)));
  const onMac = otw({ iface: 'hci0', system: { platform: 'darwin', socketConstants: constantsOfAnotherSystem } });

  assert.equal(onMac.supports('send'), false);
  assert.equal(onMac.socket().raw().hci().supports(), false);
  await assert.rejects(Promise.resolve(onMac.socket().raw().hci()), { code: 'ENOTSUPPORTED', message: /not available on darwin: AF_BLUETOOTH is not defined/ });
  await assert.rejects(Promise.resolve(onMac.send(new Packet({ buffer: hex('01 03 0c 00'), iface: { linktype: LinkLayerType.LINKTYPE_BLUETOOTH_HCI_H4 } }))), { code: 'ENOTSUPPORTED', message: /CoreBluetooth/ });
});
