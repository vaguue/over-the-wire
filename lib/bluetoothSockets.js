import os from 'node:os';

import socketModule from '#lib/socket';
import { LinkLayerType } from '#lib/enums';
import { ipSockets } from '#lib/socketBuilder';
import { PAYLOAD_WITHOUT_HEADERS } from '#lib/socketStream';
import { addressToString, addressFromString } from '#lib/layers/bluetooth';
import { Channels } from '#lib/layers/L2CAP';

const { SockAddr } = socketModule;

const ANY_ADDRESS = '00:00:00:00:00:00';
const SOCKADDR_HCI_LENGTH = 6;
const SOCKADDR_L2_LENGTH = 14;
const HCI_FILTER_LENGTH = 16;
const BITS_PER_MASK_WORD = 32;
const TYPE_MASK_BITS = 31;
const EVENT_MASK_BITS = 63;
const EVERY_BIT = 0xffffffff;

const hciChannels = {
  raw: 'HCI_CHANNEL_RAW',
  user: 'HCI_CHANNEL_USER',
  monitor: 'HCI_CHANNEL_MONITOR',
  control: 'HCI_CHANNEL_CONTROL',
};

const addressTypes = {
  classic: 'BDADDR_BREDR',
  public: 'BDADDR_LE_PUBLIC',
  random: 'BDADDR_LE_RANDOM',
};

const securityLevels = {
  sdp: 0,
  low: 1,
  medium: 2,
  high: 3,
  fips: 4,
};

const hostIsLittleEndian = os.endianness() === 'LE';

const writeHostUInt16 = (buffer, value, offset) => {
  if (hostIsLittleEndian) {
    buffer.writeUInt16LE(value, offset);
  }
  else {
    buffer.writeUInt16BE(value, offset);
  }
};

const readHostUInt16 = (buffer, offset) => {
  return hostIsLittleEndian ? buffer.readUInt16LE(offset) : buffer.readUInt16BE(offset);
};

const writeHostUInt32 = (buffer, value, offset) => {
  if (hostIsLittleEndian) {
    buffer.writeUInt32LE(value >>> 0, offset);
  }
  else {
    buffer.writeUInt32BE(value >>> 0, offset);
  }
};

const nameOfValue = (names, constants, value) => {
  const [name] = Object.entries(names).find(([, constant]) => constants[constant] === value) ?? [];
  return name ?? value;
};

const adapterNumberOf = (adapter) => {
  if (typeof adapter == 'number') {
    return adapter;
  }

  const [, number] = String(adapter).match(/(\d+)$/) ?? [];
  return Number(number);
};

const maskOf = (bits, wordCount, limit) => {
  const words = new Array(wordCount).fill(bits === undefined ? EVERY_BIT : 0);

  for (const bit of bits ?? []) {
    const position = bit & limit;
    const word = Math.floor(position / BITS_PER_MASK_WORD);
    words[word] = (words[word] | (1 << (position % BITS_PER_MASK_WORD))) >>> 0;
  }

  return words;
};

const encodeHciFilter = (filter) => {
  const { types, events, opcode = 0 } = filter === true ? {} : filter;
  const encoded = Buffer.alloc(HCI_FILTER_LENGTH);
  const [typeMask] = maskOf(types, 1, TYPE_MASK_BITS);
  const [lowEvents, highEvents] = maskOf(events, 2, EVENT_MASK_BITS);

  writeHostUInt32(encoded, typeMask, 0);
  writeHostUInt32(encoded, lowEvents, 4);
  writeHostUInt32(encoded, highEvents, 8);
  encoded.writeUInt16LE(opcode, 12);

  return encoded;
};

const encodeSecurity = (level) => {
  const number = typeof level == 'string' ? securityLevels[level] : level;

  if (!Number.isInteger(number)) {
    throw new Error(`Unknown security level ${level}, expected one of ${Object.keys(securityLevels).join(', ')}`);
  }

  return Buffer.from([number, 0]);
};

const hciAddressing = (wire, constants) => {
  return {
    destinationRequired: false,
    encode: ({ adapter = wire.adapter, channel = 'raw' } = {}) => {
      const raw = Buffer.alloc(SOCKADDR_HCI_LENGTH);

      writeHostUInt16(raw, constants.AF_BLUETOOTH, 0);
      writeHostUInt16(raw, adapter === null ? constants.HCI_DEV_NONE : adapterNumberOf(adapter), 2);
      writeHostUInt16(raw, constants[hciChannels[channel]], 4);

      return new SockAddr({ raw });
    },
    decode: (address) => {
      const raw = address.toBuffer();
      const device = readHostUInt16(raw, 2);

      return {
        adapter: device === constants.HCI_DEV_NONE ? null : `hci${device}`,
        channel: nameOfValue(hciChannels, constants, readHostUInt16(raw, 4)),
      };
    },
    defaultBind: () => {
      return { adapter: wire.adapter, channel: 'raw' };
    },
  };
};

const l2capAddressing = (wire, constants) => {
  return {
    destinationRequired: false,
    encode: ({ address = ANY_ADDRESS, addressType = 'public', cid = 0, psm = 0 } = {}) => {
      const raw = Buffer.alloc(SOCKADDR_L2_LENGTH);

      writeHostUInt16(raw, constants.AF_BLUETOOTH, 0);
      raw.writeUInt16LE(psm, 2);
      addressFromString(address).copy(raw, 4);
      raw.writeUInt16LE(cid, 10);
      raw[12] = constants[addressTypes[addressType]];

      return new SockAddr({ raw });
    },
    decode: (sockAddr) => {
      const raw = sockAddr.toBuffer();

      return {
        address: addressToString(raw.subarray(4, 10)),
        addressType: nameOfValue(addressTypes, constants, raw[12]),
        cid: raw.readUInt16LE(10),
        psm: raw.readUInt16LE(2),
      };
    },
    defaultBind: async ({ connect }) => {
      if (connect === null) {
        return null;
      }

      return {
        address: await wire.adapterAddress(),
        addressType: connect.addressType === 'classic' ? 'classic' : 'public',
        cid: connect.cid ?? 0,
      };
    },
  };
};

const bluetoothSocketsOf = (wire) => {
  return {
    title: `Sockets of the Bluetooth adapter ${wire.adapter}`,
    families: {
      bluetooth: 'AF_BLUETOOTH',
    },
    types: {
      raw: 'SOCK_RAW',
      seqpacket: 'SOCK_SEQPACKET',
    },
    protocols: {
      hci: 'BTPROTO_HCI',
      l2cap: 'BTPROTO_L2CAP',
    },
    options: {
      filter: [{ level: 'SOL_HCI', name: 'HCI_FILTER', encode: encodeHciFilter }],
      security: [{ level: 'SOL_BLUETOOTH', name: 'BT_SECURITY', encode: encodeSecurity }],
      receiveBuffer: ipSockets.options.receiveBuffer,
      sendBuffer: ipSockets.options.sendBuffer,
    },
    descriptorFlags: ipSockets.descriptorFlags,
    interfaceBinding: [],
    addressConstants: ['HCI_DEV_NONE', ...Object.values(hciChannels), ...Object.values(addressTypes)],
    defaults: {
      family: 'bluetooth',
      type: 'raw',
      protocol: 'hci',
    },
    usage: {
      describe: 'wire.socket().raw().hci()',
      address: '{ adapter, channel } for hci, { address, addressType, cid, psm } for l2cap',
    },
    impliedOptions: ({ protocol }) => {
      return protocol === 'hci' ? [{ option: 'filter', value: true }] : [];
    },
    addressing: ({ protocol }, constants) => {
      if (protocol === 'hci') {
        return hciAddressing(wire, constants);
      }

      if (protocol === 'l2cap') {
        return l2capAddressing(wire, constants);
      }

      return undefined;
    },
    delivers: ({ protocol }, { connect, bind }) => {
      if (protocol === 'hci') {
        return { linktype: LinkLayerType.LINKTYPE_BLUETOOTH_HCI_H4 };
      }

      if (protocol === 'l2cap' && (connect?.cid ?? bind?.cid) === Channels.ATT) {
        return { linktype: PAYLOAD_WITHOUT_HEADERS, startsAt: 'ATT' };
      }

      return null;
    },
  };
};

export { bluetoothSocketsOf, encodeHciFilter, encodeSecurity, hciChannels, addressTypes, securityLevels, ANY_ADDRESS };
export default { bluetoothSocketsOf };
