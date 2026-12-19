Who is on the network: a picture of the devices a capture has seen and what connects them, drawn in the terminal.

```javascript
import otw from 'over-the-wire';

const file = process.argv[2];

if (file !== undefined) {
  const recorded = await otw.topology.of(file);
  recorded.display();
  process.exit(0);
}

const wire = otw();
const network = otw.topology();
const capture = await wire.capture();

capture.pipe(network);

process.once('SIGINT', () => {
  network.display();
  wire.close();
  process.exit(0);
});
```

- `node topology.js capture.pcapng` draws a recorded capture, the same as `otw topology capture.pcapng`. Without a file it listens until Ctrl+C and draws what it heard.
- A topology is a stream: pipe a capture or a capture file into it, or give it one packet at a time with `network.observe(packet)`. It keeps what the packets tell, not the packets.
- `network.picture()` is the same thing as data: `{ devices, links }`, each device with its hardware address, addresses, names, services and open ports. `network.render({ columns, color })` is the drawing as a string, `display({ details: false })` draws the graph without the list under it.
- In the `otw` shell the wire remembers what its captures see, so `wire.display()` draws it at any moment. In a program it does not, unless the wire is made with `otw({ topology: true })`.
- On a network a device is a hardware address. The one that carries packets of many addresses that are not its own is the router, and those addresses become a cloud behind it. Names come from mDNS and from DHCP requests, services from what the device announces over mDNS, open ports from the connections it accepts.
- A link is one of two kinds, and the legend under the graph says which line is which. `factual`, solid: something was seen between the two, frames on a network, an advertisement or a connection on Bluetooth. `inferred`, dotted: nothing was seen between them, but it follows from what each one said. A device that asked for the router's address over ARP, or was given it over DHCP, is tied to that router; a device that was only heard is tied to the router when the link has one. In `picture()` every link has `kind` and `evidence`: `traffic`, `connection`, `advertisement`, `arp`, `dhcp`, `heard`, `forwarding`.
- Listening tells only what the devices say on their own. The ready-made script `discovery` asks: it sends Multicast DNS questions for the types of service on the link, then for the instances of each type, then for the host, port, description and address of each instance, and adds the answers to the picture. It runs for 3 seconds, or `timeout`. It only asks: nothing is announced and nothing is answered in anybody's name.
- A ready-made script is a file in the format of any script for `otw`: `export const options` and `export default async function (wire, args)`. So the one file is a command, `otw discovery --timeout 5000`, which prints what the script reports; a function in the shell, `running = await Scripts.discovery(wire)`, `await running.result()` and then `wire.display()`; and an import in a program, `import { discovery } from 'over-the-wire/scripts'`, then `await discovery(wire, { topology: network })`. It resolves with a `Script`, an EventEmitter with `destroy()` and `result()`: `answer` for every record it learns, `end` when it is over.
- On Bluetooth the picture has every device heard advertising, with its name, signal and every service it advertises, and every connection of the adapter, with the services read from the other side.
