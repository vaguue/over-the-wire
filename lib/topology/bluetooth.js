import { addressToString, uuidToString } from '#lib/layers/bluetooth';

const EVENT_CONNECTION_COMPLETE = 0x03;
const EVENT_DISCONNECTION_COMPLETE = 0x05;
const EVENT_LE_META = 0x3e;
const SUBEVENT_CONNECTION_COMPLETE = 0x01;
const SUBEVENT_ENHANCED_CONNECTION_COMPLETE = 0x0a;
const STATUS_SUCCESS = 0;
const ROLE_CENTRAL = 0;
const ATT_READ_BY_GROUP_TYPE_RESPONSE = 0x11;
const GROUP_HANDLES_LENGTH = 4;
const ADDRESS_LENGTH = 6;
const CLASSIC_CONNECTION_LENGTH = 9;
const DEFAULT_ADAPTER = 'adapter';

const SERVICE_LISTS = {
  0x02: 2,
  0x03: 2,
  0x04: 4,
  0x05: 4,
  0x06: 16,
  0x07: 16,
  0x14: 2,
  0x15: 16,
  0x1f: 4,
};

const SERVICE_DATA = {
  0x16: 2,
  0x20: 4,
  0x21: 16,
};

const FLAGS = 0x01;
const TX_POWER = 0x0a;
const APPEARANCE = 0x19;
const MANUFACTURER_DATA = 0xff;

const SERVICE_NAMES = {
  '1800': 'Generic Access',
  '1801': 'Generic Attribute',
  '180a': 'Device Information',
  '180d': 'Heart Rate',
  '180f': 'Battery',
  '1812': 'Human Interface Device',
  '1816': 'Cycling Speed and Cadence',
  '181a': 'Environmental Sensing',
  '181c': 'User Data',
  '1826': 'Fitness Machine',
  'fd6f': 'Exposure Notification',
  'fe2c': 'Google Fast Pair',
  'fe9f': 'Google',
  'feaa': 'Eddystone',
  'fef3': 'Google Nearby',
  'fd5a': 'Samsung SmartTag',
  'fcf1': 'Google Find My Device',
};

const COMPANY_NAMES = {
  0x0006: 'Microsoft',
  0x004c: 'Apple',
  0x0059: 'Nordic Semiconductor',
  0x0075: 'Samsung',
  0x0087: 'Garmin',
  0x00e0: 'Google',
  0x0157: 'Huami',
  0x038f: 'Xiaomi',
  0x0499: 'Ruuvi',
};

const describedService = (uuid) => {
  return SERVICE_NAMES[uuid] === undefined ? uuid : `${SERVICE_NAMES[uuid]} (${uuid})`;
};

class BluetoothObserver {
  constructor() {
    this.adapters = new Map();
    this.peers = new Map();
    this.connections = new Map();
  }

  adapterOf(packet) {
    const name = packet.iface?.name ?? DEFAULT_ADAPTER;

    if (!this.adapters.has(name)) {
      this.adapters.set(name, { name, packets: 0 });
    }

    return this.adapters.get(name);
  }

  peerOf(address) {
    const known = this.peers.get(address);

    if (known !== undefined) {
      return known;
    }

    const peer = {
      address,
      addressType: null,
      names: new Set(),
      services: new Set(),
      serviceData: new Map(),
      manufacturers: new Set(),
      details: new Map(),
      signal: null,
      advertisements: 0,
      heardBy: new Set(),
    };

    this.peers.set(address, peer);

    return peer;
  }

  observe(packet) {
    const event = packet.layers.HCIEvent;
    const data = packet.layers.ACL;

    if (event === undefined && data === undefined && packet.layers.HCI === undefined) {
      return false;
    }

    const adapter = this.adapterOf(packet);
    adapter.packets++;

    if (event !== undefined) {
      this.observeEvent(event, adapter);
    }

    if (data !== undefined) {
      this.observeData(packet, data, adapter);
    }

    return true;
  }

  observeEvent(event, adapter) {
    for (const report of event.advertisingReports ?? []) {
      this.observeAdvertisement(report, adapter);
    }

    if (event.code === EVENT_LE_META && [SUBEVENT_CONNECTION_COMPLETE, SUBEVENT_ENHANCED_CONNECTION_COMPLETE].includes(event.subevent) && event.status === STATUS_SUCCESS) {
      this.open(adapter, event.handle, {
        peer: event.peerAddress,
        transport: 'low energy',
        initiatedBy: event.role === ROLE_CENTRAL ? 'adapter' : 'peer',
      });
    }

    if (event.code === EVENT_CONNECTION_COMPLETE && event.parameters.length >= CLASSIC_CONNECTION_LENGTH && event.parameters[0] === STATUS_SUCCESS) {
      this.open(adapter, event.parameters.readUInt16LE(1), {
        peer: addressToString(event.parameters.subarray(3, 3 + ADDRESS_LENGTH)),
        transport: 'classic',
        initiatedBy: null,
      });
    }

    if (event.code === EVENT_DISCONNECTION_COMPLETE && event.status === STATUS_SUCCESS) {
      const connection = this.connections.get(`${adapter.name} ${event.handle}`);

      if (connection !== undefined) {
        connection.open = false;
      }
    }
  }

  observeAdvertisement(report, adapter) {
    const peer = this.peerOf(report.address);

    peer.advertisements++;
    peer.addressType = report.addressType ?? peer.addressType;
    peer.signal = report.rssi ?? peer.signal;
    peer.heardBy.add(adapter.name);

    if (report.name !== null && report.name !== undefined) {
      peer.names.add(report.name);
    }

    for (const { type, value } of report.structures ?? []) {
      this.observeStructure(peer, type, value);
    }
  }

  observeStructure(peer, type, value) {
    const listedLength = SERVICE_LISTS[type];

    if (listedLength !== undefined) {
      for (let offset = 0; offset + listedLength <= value.length; offset += listedLength) {
        peer.services.add(uuidToString(value.subarray(offset, offset + listedLength)));
      }

      return;
    }

    const dataLength = SERVICE_DATA[type];

    if (dataLength !== undefined && value.length >= dataLength) {
      const uuid = uuidToString(value.subarray(0, dataLength));

      peer.services.add(uuid);
      peer.serviceData.set(uuid, value.subarray(dataLength).toString('hex'));
      return;
    }

    if (type === MANUFACTURER_DATA && value.length >= 2) {
      const company = value.readUInt16LE(0);
      peer.manufacturers.add(COMPANY_NAMES[company] ?? `company 0x${company.toString(16).padStart(4, '0')}`);
      return;
    }

    if (type === FLAGS && value.length >= 1) {
      peer.details.set('flags', `0x${value[0].toString(16).padStart(2, '0')}`);
    }

    if (type === TX_POWER && value.length >= 1) {
      peer.details.set('tx power', `${value.readInt8(0)} dBm`);
    }

    if (type === APPEARANCE && value.length >= 2) {
      peer.details.set('appearance', `0x${value.readUInt16LE(0).toString(16).padStart(4, '0')}`);
    }
  }

  open(adapter, handle, { peer, transport, initiatedBy }) {
    this.peerOf(peer);

    this.connections.set(`${adapter.name} ${handle}`, {
      adapter: adapter.name,
      handle,
      peer,
      transport,
      initiatedBy,
      open: true,
      packets: 0,
      services: new Set(),
    });
  }

  observeData(packet, data, adapter) {
    const key = `${adapter.name} ${data.handle}`;

    if (!this.connections.has(key)) {
      this.connections.set(key, {
        adapter: adapter.name,
        handle: data.handle,
        peer: null,
        transport: null,
        initiatedBy: null,
        open: true,
        packets: 0,
        services: new Set(),
      });
    }

    const connection = this.connections.get(key);
    connection.packets++;

    const attribute = packet.layers.ATT;

    if (attribute?.opcode !== ATT_READ_BY_GROUP_TYPE_RESPONSE || !Buffer.isBuffer(attribute.data)) {
      return;
    }

    const entryLength = attribute.entryLength;

    if (entryLength <= GROUP_HANDLES_LENGTH) {
      return;
    }

    for (let offset = 0; offset + entryLength <= attribute.data.length; offset += entryLength) {
      connection.services.add(uuidToString(attribute.data.subarray(offset + GROUP_HANDLES_LENGTH, offset + entryLength)));
    }
  }

  peerIdOf(connection) {
    return connection.peer === null ? `bluetooth handle ${connection.adapter} ${connection.handle}` : `bluetooth ${connection.peer}`;
  }

  picture() {
    const devices = [];
    const links = [];
    const gattServices = new Map();

    for (const connection of this.connections.values()) {
      const id = this.peerIdOf(connection);
      gattServices.set(id, new Set([...(gattServices.get(id) ?? []), ...connection.services]));
    }

    for (const adapter of this.adapters.values()) {
      devices.push({
        id: `adapter ${adapter.name}`,
        medium: 'bluetooth',
        kind: 'adapter',
        hardwareAddress: null,
        addresses: [],
        names: [adapter.name],
        roles: ['this adapter'],
        services: [],
        openPorts: [],
        packets: adapter.packets,
        details: {},
      });
    }

    for (const peer of this.peers.values()) {
      const id = `bluetooth ${peer.address}`;
      const services = new Set([...peer.services, ...(gattServices.get(id) ?? [])]);

      devices.push({
        id,
        medium: 'bluetooth',
        kind: 'peripheral',
        hardwareAddress: peer.address,
        addresses: [peer.address],
        names: [...peer.names],
        roles: [],
        services: [...services].map((uuid) => {
          return { type: describedService(uuid), instances: [], port: null, target: null, text: peer.serviceData.has(uuid) ? [peer.serviceData.get(uuid)] : [] };
        }),
        openPorts: [],
        packets: peer.advertisements,
        signal: peer.signal,
        details: {
          ...Object.fromEntries(peer.details),
          ...(peer.manufacturers.size > 0 ? { 'manufacturer data of': [...peer.manufacturers].join(', ') } : {}),
        },
      });

      for (const adapter of peer.heardBy) {
        links.push({ from: `adapter ${adapter}`, to: id, kind: 'factual', evidence: 'advertisement', label: peer.signal === null ? null : `${peer.signal} dBm`, packets: peer.advertisements });
      }
    }

    for (const connection of this.connections.values()) {
      const id = this.peerIdOf(connection);

      if (connection.peer === null) {
        devices.push({
          id,
          medium: 'bluetooth',
          kind: 'peripheral',
          hardwareAddress: null,
          addresses: [],
          names: [`handle 0x${connection.handle.toString(16).padStart(4, '0')}`],
          roles: ['connected before the capture began'],
          services: [...connection.services].map((uuid) => {
            return { type: describedService(uuid), instances: [], port: null, target: null, text: [] };
          }),
          openPorts: [],
          packets: connection.packets,
          details: {},
        });
      }

      links.push({
        from: `adapter ${connection.adapter}`,
        to: id,
        kind: 'factual',
        evidence: 'connection',
        label: `handle 0x${connection.handle.toString(16).padStart(4, '0')}${connection.open ? '' : ' closed'}`,
        packets: connection.packets,
        transport: connection.transport,
        initiatedBy: connection.initiatedBy,
        open: connection.open,
      });
    }

    return { devices, links };
  }
}

export { BluetoothObserver };
export default { BluetoothObserver };
