`hcitool lescan`: every Bluetooth Low Energy device heard advertising, with its signal strength and name. Without arguments it scans with the `hci0` adapter through an HCI socket, on Linux. Give it a capture file to list the advertisers recorded there, on any system.

```javascript
import fs from 'node:fs';

import otw, { hcicommand } from 'over-the-wire';

const ACTIVE_SCAN_EVERY_10_MS = [0x01, 0x10, 0x00, 0x10, 0x00, 0x00, 0x00];
const SCANNING = [0x01, 0x00];
const NOT_SCANNING = [0x00, 0x00];

const file = process.argv[2];
const wire = otw('hci0');

const fromFile = (path) => {
  const format = path.endsWith('.pcapng') ? 'pcapng' : 'pcap';
  return fs.createReadStream(path).pipe(otw.pcap.createReadStream({ format }));
};

const fromTheAdapter = async () => {
  const controller = await wire.socket().raw().hci();

  controller.write(wire.packet().hci().hcicommand({ opcode: hcicommand.LE_SET_SCAN_PARAMETERS, parameters: ACTIVE_SCAN_EVERY_10_MS }));
  controller.write(wire.packet().hci().hcicommand({ opcode: hcicommand.LE_SET_SCAN_ENABLE, parameters: SCANNING }));

  process.once('SIGINT', () => {
    controller.write(wire.packet().hci().hcicommand({ opcode: hcicommand.LE_SET_SCAN_ENABLE, parameters: NOT_SCANNING }), () => {
      wire.close();
    });
  });

  return controller;
};

const packets = file === undefined ? await fromTheAdapter() : fromFile(file);
const namesHeard = new Map();

packets.on('data', (packet) => {
  for (const { address, rssi, name } of packet.layers.HCIEvent?.advertisingReports ?? []) {
    const isNew = !namesHeard.has(address);
    const gotItsName = name !== null && namesHeard.get(address) === null;

    if (isNew || gotItsName) {
      console.log(`${address}  ${String(rssi).padStart(4)} dBm  ${name ?? ''}`.trimEnd());
      namesHeard.set(address, name);
    }
  }
});
```

```
# node advertisers.js
00:aa:01:01:00:01   127 dBm  otw-peer
```

This is the output against a virtual controller, which has no radio and reports 127 for "no measurement"; a real one gives a negative number.

- The HCI socket is the adapter itself: what is written to it is a command for the controller, what is read from it is every event the controller reports. Commands for the controller need root.
- The script starts the scan itself and stops it on Ctrl-C. A system Bluetooth service that scans at the same time may refuse or undo these commands.
- macOS and Windows give applications no access to HCI: there the socket rejects with `ENOTSUPPORTED` and the reason. Capture files are read everywhere, and one to read comes from `tcpdump -i bluetooth0 -w scan.pcap` or from Wireshark on Linux.
