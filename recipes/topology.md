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
- On a network a device is a hardware address. The one that carries packets of many addresses that are not its own is the router, and those addresses become a cloud behind it. Names come from mDNS, NetBIOS, LLMNR and DHCP requests, services from what the device announces over mDNS, open ports from the connections it accepts. What a device said over NetBIOS, SSDP and LLMNR is listed under it, a line for each protocol, and is `said` in `picture()`.
- A link is one of two kinds, and the legend under the graph says which line is which. `factual`, solid: something was seen between the two, frames on a network, an advertisement or a connection on Bluetooth. `inferred`, dotted: nothing was seen between them, but it follows from what each one said. A device that asked for the router's address over ARP, or was given it over DHCP, is tied to that router; a device that was only heard is tied to the router when the link has one. In `picture()` every link has `kind` and `evidence`: `traffic`, `connection`, `advertisement`, `arp`, `dhcp`, `heard`, `forwarding`.
- Listening tells only what the devices say on their own. The ready-made script `discovery` asks, over four protocols, and adds the answers to the picture. It runs for 3 seconds, or `timeout`. It only asks: nothing is announced and nothing is answered in anybody's name.
  - `mdns`: Multicast DNS questions for the types of service on the link, then for the instances of each type, then for the host, port, description and address of each instance.
  - `netbios`: a node status query to every address it knows. A Windows machine or Samba answers with its names, its workgroup and its hardware address.
  - `ssdp`: one search for `ssdp:all`. Every UPnP device answers with its type, its server string and the address of its description. The description itself is not fetched.
  - `llmnr`: the name of every address it knows, asked as `in-addr.arpa`. Windows machines that do not speak Multicast DNS answer.
- The addresses `discovery` knows are the ARP table of the system, the devices already in the picture, and whoever answers while it runs. `over` chooses the protocols: `otw -s discovery -- --over mdns,ssdp`, or `discovery(wire, { over: ['mdns', 'ssdp'] })`. Only IPv4 is asked.
- `discovery` is a [script](./scripts.md), so the one file is a command, `otw -s discovery -- --timeout 5000`, which prints every question and answer; a function in the shell, `run = Scripts.discovery(wire)`, then `wire.display()` once it is over; and an import in a program, `import { discovery } from 'over-the-wire/scripts'`, then `discovery(wire, { topology: network })`. The run emits `question` with `protocol`, `to`, `name` and `type` for every question asked, `answer` with `protocol`, `from` and the `record` for every record learned, and `done` with the topology at the end. A `record` of `ssdp` is the header fields of the answer by lowercase name.
- On Bluetooth the picture has every device heard advertising, with its name, signal and every service it advertises, and every connection of the adapter, with the services read from the other side.
