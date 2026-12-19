`arping`: ask who has an address on the local network and print the hardware address that answers.

```javascript
import otw, { arp } from 'over-the-wire';

const target = process.argv[2];

const wire = otw();
const request = await wire.packet().arp({ opcode: arp.WHO_HAS, protocolDst: target });

const sentAt = process.hrtime.bigint();
const answer = await wire.send(request).expect({ timeout: 1000 });

if (answer === null) {
  console.log(`no answer from ${target} on ${request.iface.name}`);
}
else {
  const elapsedMs = Number(process.hrtime.bigint() - sentAt) / 1e6;
  console.log(`${target} is at ${answer.layers.ARP.hardwareSrc} on ${request.iface.name}, ${elapsedMs.toFixed(3)} ms`);
}

wire.close();
```

- The request names only the address it asks about. Awaited, it gets the rest from the interface that leads there: the hardware and IPv4 address of the sender, and an Ethernet header to the broadcast address.
- `expect()` without a filter waits for the answer to what was sent: an `is-at` from the address that was asked about.
- A field that is written stays as written, so a request in somebody else's name is `arp({ opcode: arp.WHO_HAS, hardwareSrc, protocolSrc, protocolDst })`.
- Without `await` nothing is filled in: the packet is the ARP header alone, with zeros for the sender.

The same thing ready-made is the script `arping`: `otw -f arping 192.168.1.1` as a command, the first argument being the same as `target` and the other options given as `--name value`; `Scripts.arping` in the `otw` shell; `import { arping } from 'over-the-wire/scripts'` in a program. `arping(wire, { target: '192.168.1.1' })` gives a [run](./scripts.md), which emits `done` with `{ target, iface, mac, ms }`, `mac` being `null` when nobody answered; `stop()` stops it.
