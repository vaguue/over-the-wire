import { OsiModelLayers } from '#lib/layers/osi';
import { makeLayer, attach } from '#lib/layers/define';
import { bytesOf, attachBytesAfterHeader } from '#lib/layers/bluetooth';

const OCF_BITS = 10;
const OCF_MASK = 0x03ff;

const Groups = {
  LINK_CONTROL: 0x01,
  LINK_POLICY: 0x02,
  CONTROLLER: 0x03,
  INFORMATIONAL: 0x04,
  STATUS: 0x05,
  LE_CONTROLLER: 0x08,
  VENDOR: 0x3f,
};

const opcodeOf = (ogf, ocf) => {
  return (ogf << OCF_BITS) | ocf;
};

const Commands = {
  RESET: opcodeOf(Groups.CONTROLLER, 0x0003),
  DISCONNECT: opcodeOf(Groups.LINK_CONTROL, 0x0006),
  READ_BD_ADDR: opcodeOf(Groups.INFORMATIONAL, 0x0009),
  LE_SET_ADVERTISING_PARAMETERS: opcodeOf(Groups.LE_CONTROLLER, 0x0006),
  LE_SET_ADVERTISING_DATA: opcodeOf(Groups.LE_CONTROLLER, 0x0008),
  LE_SET_ADVERTISING_ENABLE: opcodeOf(Groups.LE_CONTROLLER, 0x000a),
  LE_SET_SCAN_PARAMETERS: opcodeOf(Groups.LE_CONTROLLER, 0x000b),
  LE_SET_SCAN_ENABLE: opcodeOf(Groups.LE_CONTROLLER, 0x000c),
  LE_CREATE_CONNECTION: opcodeOf(Groups.LE_CONTROLLER, 0x000d),
};

const commandNames = Object.fromEntries(Object.entries(Commands).map(([name, value]) => [value, name]));

const HCICommand = (() => {
  const { Layer, proto, baseLength } = makeLayer('HCICommand', `
    //@LE HCI command. A command from the host to its Bluetooth controller: start scanning, connect, reset. Recognised under HCI as packet type 1.
    struct HCICommandHeader {
      // The command, one of hcicommand.*, or build it from ogf and ocf.
      uint16_t opcode;
      // Bytes of parameters. Filled automatically.
      uint8_t parameterLength;
    } __attribute__((packed));
  `, {
    osi: OsiModelLayers.DataLink,
    length: ($) => $._buf.length,
    toAlloc: (data) => baseLength + bytesOf(data?.parameters).length,
  });

  attach.virtualField(proto, 'ogf', {
    get() {
      return this.opcode >> OCF_BITS;
    },
    set(ogf) {
      this.opcode = opcodeOf(ogf, this.ocf);
    },
  });

  attach.virtualField(proto, 'ocf', {
    get() {
      return this.opcode & OCF_MASK;
    },
    set(ocf) {
      this.opcode = opcodeOf(this.ogf, ocf);
    },
  });

  attach.virtualField(proto, 'opcodeName', {
    get() {
      return commandNames[this.opcode];
    },
  });

  attachBytesAfterHeader(proto, 'parameters', baseLength);

  const mergeHeader = proto.merge;

  proto.merge = function merge(data) {
    mergeHeader.call(this, data);

    if (data.opcode === undefined) {
      this.opcode = opcodeOf(data.ogf ?? 0, data.ocf ?? 0);
    }

    if (data.parameters !== undefined) {
      this.parameters = data.parameters;
    }
  };

  attach.toObjectExtras(proto, ['opcodeName', 'ogf', 'ocf', 'parameters']);

  attach.defaults(proto, {
    parameterLength: ($) => $.parameters.length,
  });

  return Layer;
})();

attach.docs(HCICommand, {
  fields: {
    ogf: 'Opcode group, one of hcicommand.OGF_*.',
    ocf: 'Number of the command inside its group.',
    opcodeName: 'Read only: name of the command when it is a known one.',
    parameters: 'Buffer with the command parameters.',
  },
  constants: [
    {
      title: 'Commands',
      field: 'opcode',
      values: Commands,
    },
    {
      title: 'Opcode groups',
      field: 'ogf',
      values: Object.fromEntries(Object.entries(Groups).map(([name, value]) => [`OGF_${name}`, value])),
    },
  ],
  example: 'wire.packet().hci().hcicommand({ opcode: hcicommand.LE_SET_SCAN_ENABLE, parameters: Buffer.from([1, 0]) })',
});

export { HCICommand, Commands, Groups };
export default { HCICommand };
