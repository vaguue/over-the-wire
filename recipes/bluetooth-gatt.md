Read a characteristic of a Bluetooth Low Energy device by its UUID (`gatttool --char-read --uuid`). An L2CAP socket on the attribute channel does it: the system makes the connection, the script speaks ATT over it. Without a UUID it reads the device name.

```javascript
import otw, { att, l2cap } from 'over-the-wire';

const DEVICE_NAME = '2a00';
const SMALLEST_ATT_MTU = 23;
const HANDLE_LENGTH = 2;

const [address, uuid = DEVICE_NAME, addressType = 'public'] = process.argv.slice(2);

const wire = otw('hci0');
const description = wire.socket().seqpacket().l2cap().connect({ address, addressType, cid: l2cap.CID_ATT });

if (!description.supports()) {
  console.log(`no Bluetooth sockets for this process: ${description.availability().reason}`);
  process.exit(1);
}

const device = await description;

device.on('data', (packet) => {
  if (packet.layers.ATT.opcode === att.EXCHANGE_MTU_REQUEST) {
    device.write(wire.packet().att({ opcode: att.EXCHANGE_MTU_RESPONSE, mtu: SMALLEST_ATT_MTU }));
  }
});

const concernsTheRead = (packet) => {
  const message = packet.layers.ATT;
  const isTheValue = message.opcode === att.READ_BY_TYPE_RESPONSE;
  const isTheRefusal = message.opcode === att.ERROR_RESPONSE && message.requestOpcode === att.READ_BY_TYPE_REQUEST;
  return isTheValue || isTheRefusal;
};

const answered = device.expect(concernsTheRead, { timeout: 5000 });
device.write(wire.packet().att({ opcode: att.READ_BY_TYPE_REQUEST, startHandle: 0x0001, endHandle: 0xffff, uuid }));
const answer = (await answered)?.layers.ATT;

if (answer === undefined) {
  console.log(`${address} did not answer`);
}
else if (answer.opcode === att.ERROR_RESPONSE) {
  console.log(`${address} refused: error 0x${answer.errorCode.toString(16).padStart(2, '0')}`);
}
else {
  for (let position = 0; position + answer.entryLength <= answer.data.length; position += answer.entryLength) {
    const handle = answer.data.readUInt16LE(position);
    const value = answer.data.subarray(position + HANDLE_LENGTH, position + answer.entryLength);
    console.log(`handle 0x${handle.toString(16).padStart(4, '0')}  ${value.toString('hex')}  ${JSON.stringify(value.toString())}`);
  }
}

wire.close();
```

```
# node gatt-read.js 00:aa:01:01:00:01
handle 0x0003  426c75655a20352e3636  "BlueZ 5.66"
```

- Linux only: `AF_BLUETOOTH` sockets exist nowhere else. On macOS and Windows `supports()` is false and the reason says that the system has no such sockets. It was run as root.
- `otw('hci0')` chooses the adapter: the socket is bound to its address before it connects. The third argument is `random` for a device that advertises a random address.
- A device may ask for a larger MTU before it answers, and the script answers with the smallest one.
- A packet read from this socket starts at ATT, there is no HCI or L2CAP header in front of it: the system keeps those.
- The address to give comes from [the advertisers nearby](./bluetooth-advertisers.md).
