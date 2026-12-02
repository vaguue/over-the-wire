<p align='center'>
  <img src='assets/s1.svg' width='180' alt='Hacker spider'>
</p>


# Over-the-wire [![GitHub license](https://img.shields.io/github/license/vaguue/over-the-wire?style=flat)](https://github.com/vaguue/over-the-wire/blob/main/LICENSE) [![npm](https://img.shields.io/npm/v/over-the-wire)](https://www.npmjs.com/package/over-the-wire) ![Development Status](https://img.shields.io/badge/status-in_development-orange)

*The project is currently under active development.*

Packets from JavaScript: describe one, send it, read the answer.

```
$ sudo otw
otw> p = wire.p.ipv4({ dst: 'github.com' }).icmp()
<Packet eth0 | 50 bytes | Ethernet 8e:72:8c:0e:83:21 > 2a:f8:9a:39:49:72 / IPv4 172.17.0.3 > 4.158.254.48 / ICMP>
otw> r = wire.s(p).ex()
<Packet eth0 | 50 bytes | Ethernet 2a:f8:9a:39:49:72 > 8e:72:8c:0e:83:21 / IPv4 4.158.254.48 > 172.17.0.3 / ICMP>
otw> r.ipv4.src
'4.158.254.48'
```

1. `wire.p` starts a packet. Only what matters is written: the destination and the kind of message. The shell awaits the description, so the name is looked up, the route is found, and the addresses and the Ethernet layer are filled in the way the host would send it.
2. `wire.s(p)` sends it and `.ex()` waits for the answer to it: here the echo reply with the same identifier and sequence number.
3. The answer is a packet too, read layer by lowercase layer: `r.ipv4`, `r.icmp`.

A ping of your own in a few lines — one echo request a second, each answer timed, the Node.js way:

```javascript
import otw, { icmp } from 'over-the-wire';

const wire = otw();
const host = process.argv[2] ?? 'github.com';
let sequence = 0;

setInterval(async () => {
  const sentAt = Date.now();
  const reply = await wire
    .send(wire.packet().ipv4({ dst: host }).icmp({ id: process.pid & 0xffff, sequence: ++sequence }))
    .expect({ timeout: 1000 });

  console.log(reply === null
    ? `${host} seq=${sequence} timed out`
    : `${host} seq=${sequence} ${Date.now() - sentAt} ms ttl=${reply.ipv4.timeToLive}`);
}, 1000);
```

The session above is recorded in [`assets/demo.cast`](./assets/demo.cast): `asciinema play assets/demo.cast`.

## Overview
`over-the-wire` is a Node.js packet manipulation library supporting:
- Packet crafting and parsing
- Capturing network traffic and sending packets in all formats
- Parsing and serializing pcap and pcapng file formats
- Creating custom non-TCP/UDP socket instances

## Installation

```bash
npm install over-the-wire --save
```

`npm install --global over-the-wire` puts the `otw` command on the path; without that it runs as `npx over-the-wire`.

## System Requirements
- Libpcap/WinPcap/Npcap library installed (if Wireshark is installed on your system, you are good to go)
- Node.js 18 or higher. The package is an ES module: use `import`. `require('over-the-wire')` works on Node.js versions that can load ES modules through `require` (20.19+, 22.12+) and returns the module namespace, so the callable is `require('over-the-wire').default`.
- C++ compiler and CMake, if there are no prebuilt bindings for your system
- Capturing and sending need the same privileges as tcpdump, so run with `sudo` unless your user can already open capture devices.

Prebuilt bindings are published for Linux (glibc 2.28 or newer and musl, x64 and arm64), macOS 11 or newer (arm64 and x64) and Windows (x64). One binary serves every supported Node.js version. The Linux binaries carry their own libpcap, so nothing has to be installed next to them. When a prebuilt binary is missing or does not load, the install step says why and builds from source. `OVER_THE_WIRE_PREBUILDS` points the install step at a mirror of the release assets.

## Recipes
Familiar tools rewritten as short scripts, and a few everyday tasks. They live in [`recipes/`](./recipes) and are the first chapter of the [documentation](https://vaguue.github.io/over-the-wire/):

- [`ping`](./recipes/ping.md)
- [`traceroute`](./recipes/traceroute.md)
- [`dig`](./recipes/dig.md)
- [`arping`](./recipes/arping.md)
- [`tcpdump`](./recipes/tcpdump.md)
- [`nmap -sS`](./recipes/syn-scan.md)
- [`netstat -tulpn`](./recipes/netstat.md)
- [Bluetooth Low Energy devices advertising nearby](./recipes/bluetooth-advertisers.md)
- [Read a characteristic of a Bluetooth Low Energy device (`gatttool`)](./recipes/bluetooth-gatt.md)
- [Did my handshake get an answer?](./recipes/handshake-answered.md)
- [Send a packet and wait for the reply](./recipes/send-and-wait.md)
- [Capture traffic into a pcapng file](./recipes/capture-to-file.md)
- [Read a capture file](./recipes/read-capture-file.md)
- [Craft a packet byte for byte](./recipes/craft-by-hand.md)

## A complete script
This is traceroute, written with the Node.js standard library and over-the-wire. Each probe is described from the IP layer up; the interface, the source addresses and the gateway's link-layer address are filled in the way the host would send it. The script waits for each answer with a timeout and saves the whole exchange to a pcapng file.

```javascript
import fs from 'node:fs';
import dns from 'node:dns/promises';

import otw, { icmp } from 'over-the-wire';

const MAX_HOPS = 30;
const ANSWER_TIMEOUT_MS = 1000;

const traceroute = async (host) => {
  const { address: target } = await dns.lookup(host, { family: 4 });

  const wire = otw();
  const capture = await wire.capture(wire.filter().icmp());

  const dump = otw.pcap.createWriteStream({ format: 'pcapng' });
  dump.pipe(fs.createWriteStream('traceroute.pcapng'));
  capture.pipe(dump);

  const id = Math.floor(Math.random() * 0xffff);

  console.log(`traceroute to ${host} (${target}), ${MAX_HOPS} hops max`);

  for (let timeToLive = 1; timeToLive <= MAX_HOPS; timeToLive++) {
    const probe = await wire.packet()
      .ipv4({ dst: target, timeToLive })
      .icmp({ type: icmp.ECHO_REQUEST, id, sequence: timeToLive });

    const addressedToUs = wire.filter()
      .ipv4({ dst: probe.layers.IPv4.src })
      .icmp({ type: [icmp.ECHO_REPLY, icmp.TIME_EXCEEDED] });

    const sentAt = Date.now();
    capture.write(probe);
    const answer = await capture.expect(addressedToUs, { timeout: ANSWER_TIMEOUT_MS });

    if (answer === null) {
      console.log(`${timeToLive}  *`);
      continue;
    }

    console.log(`${timeToLive}  ${answer.layers.IPv4.src}  ${Date.now() - sentAt} ms`);

    if (answer.layers.ICMP.type === icmp.ECHO_REPLY) {
      break;
    }
  }

  capture.destroy();
  dump.end();
};

traceroute(process.argv[2] ?? '8.8.8.8').catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
```

Capturing needs the same privileges as tcpdump, so run it with `sudo` unless your user can already open capture devices.

### Building packets the way the host would send them

`otw()` returns a context that knows the routing table, the neighbour table and the local interfaces. A packet described through it can be awaited: the interface, the source addresses and the next hop's link-layer address are filled in the way the network stack would, and the Ethernet layer is added when it's left out.

```javascript
import otw, { icmp } from 'over-the-wire';

const wire = otw();

const pkt = await wire.packet()
  .ipv4({ dst: '8.8.8.8' })
  .icmp({ type: icmp.ECHO_REQUEST, id: 1, sequence: 1 });

console.log(pkt.iface.name, pkt.layers.Ethernet.dst, pkt.layers.IPv4.src);
```

- A destination can be a host name: `.ipv4({ dst: 'github.com' })` is looked up when the packet is awaited.
- Anything set explicitly is kept as written.
- Without `await`, nothing is looked up: `.build()` and `.buffer` give the packet exactly as described, and writing the un-awaited builder to a device sends that.
- `otw({ iface: 'en0' })` binds the context to one interface. Lookups are cached per context for a few seconds, `wire.flush()` drops them.
- The link layer follows the interface: Ethernet where there is one, the loopback header on tunnels and loopback interfaces, none where the interface carries bare IP.
- An unknown next hop is resolved by the host: one empty-handed datagram is sent to it so the kernel performs ARP or neighbour discovery, and the answer is read back from the neighbour table.
- When something can't be resolved the promise rejects with a `code`: `ENOROUTE`, `ENONEIGHBOUR` (the next hop did not answer) or `ENOADDRESS`.
- `otw.registerLayer(MyLayer)` adds a protocol to the builders.

### Filters, capturing and waiting for an answer

`wire.filter()` describes packets with the same layer and field names as the packet builder. A filter compiles to a capture filter expression where one exists, and matches parsed packets in process either way.

```javascript
const handshake = wire.filter()
  .ipv4({ host: '203.0.113.10' })
  .udp({ port: 51820 });

handshake.toString();
// 'ip and ip host 203.0.113.10 and udp and udp port 51820'

handshake.matches(packet);
```

- Values can be a single value, a list of alternatives, a comparison (`{ lt: 5 }`, `gt`, `lte`, `gte`, `ne`) or a function.
- `host` and `port` match either direction. TCP flags are matched by name: `.tcp({ flags: { syn: 1, ack: 0 } })`.
- `.or(other)` and `.not(other)` take a filter or a function describing one; `.raw('...')` embeds a capture filter expression.
- Fields with no capture filter equivalent still match in process; `filter.expressible` tells which kind a filter is.

Devices and socket streams can wait for a packet. `expect` resolves with the next packet matching a filter, or `null` when the timeout passes. Packets that arrive between two calls are kept, so nothing is missed in between.

```javascript
const capture = await wire.capture(handshake);

const outgoing = await capture.expect(wire.filter().ipv4({ dst: '203.0.113.10' }), { timeout: 30000 });
const incoming = await capture.expect(wire.filter().ipv4({ src: '203.0.113.10' }), { timeout: 5000 });

console.log(incoming === null ? 'no reply' : 'answered');
```

`wire.send(packet)` resolves the packet if it is still a description, writes it to the interface it routes through, and can wait for the answer:

```javascript
const reply = await wire
  .send(wire.packet().ipv4({ dst: '203.0.113.10' }).udp({ src: 40000, dst: 51820 }).payload({ data }))
  .expect(wire.filter().udp({ src: 51820 }), { timeout: 2000 });
```

Without a filter, `.expect()` waits for the answer to the packet that was sent:

| Sent | Its answer |
|---|---|
| ICMP or ICMPv6 echo request | The echo reply with the same identifier and sequence number, from the destination |
| TCP segment | A segment from the destination between the same two ports |
| UDP datagram | A datagram from the destination between the same two ports |
| ARP who-has | The is-at for the address that was asked about |
| Any other IP packet | A packet from the destination |

An ICMP error report addressed to the sender (unreachable, time exceeded) also counts as the answer to an IP packet.

`wire.close()` closes the devices opened by `send`.

### Sockets

`wire.socket()` describes a socket the same way `wire.packet()` describes a packet, and opens it when awaited. The system keeps the lower layers: it routes, fills in the IP header and delivers only what is addressed to the socket.

```javascript
const description = wire.socket().inet().raw().icmp().dontFragment().timeToLive(3).to({ ip: '8.8.8.8' });

if (description.supports()) {
  const socket = await description;
  socket.write(wire.packet().icmp({ type: icmp.ECHO_REQUEST, id: 1, sequence: 1 }));
  const answer = await socket.expect(() => true, { timeout: 1000 });
}
```

- The wire decides what can be described: a [Bluetooth wire](#bluetooth) offers `hci()` and `l2cap()`, an IP wire offers `inet()`, `inet6()`, `raw()`, `dgram()`, the protocols (`icmp()`, `icmpv6()`, `udp()`, `tcp()`, `gre()`, `rawIp()`, or `protocol(number)`), the options (`broadcast()`, `reuseAddress()`, `timeToLive(64)`, `headerIncluded()`, `dontFragment()`, ...) and the descriptor flags (`blocking()`, `closeOnExec()`).
- What can be opened is not a table in the library, the wire asks the system: `description.supports()` tries the described family, type and protocol for this process and remembers the answer, `description.availability()` adds the reason (`Operation not permitted` for a raw socket without root), `wire.socketSupport()` lists every combination. `otw docs socket` prints all of it.
- The numbers are on the wire, not imported: `wire.sockets.SOL_SOCKET`, `wire.sockets.IPPROTO_ICMP`. `.option(level, name, value)` sets anything that has no name, `socket.socket.fcntl(command, value)` any other descriptor flag.
- An option the system does not have or refuses never throws. The socket opens without it and `socket.unsupported` says which and why: `[{ option: 'reusePort', reason: 'SO_REUSEPORT is not defined on win32' }]`. An option spelled differently per system, like `dontFragment()`, uses the spelling the system has.
- A socket that cannot exist at all rejects with a `code`: `ENOTSUPPORTED` when the system has no such family, type or protocol, `ESOCKET` when the system refuses to open it.
- `otw({ iface: 'en0' }).socket()` binds the socket to that interface where the system allows it.
- The result is a `SocketStream`: a duplex stream of packets with `expect`, `bind`, `connect`. `wire.close()` closes the sockets the wire opened.

### Protocol constants

Every protocol has a lowercase namespace with the numbers its fields take, so a script never has to declare them:

```javascript
import otw, { icmp, dns, tcp, ethernet, arp } from 'over-the-wire';

wire.packet().ipv4({ dst }).icmp({ type: icmp.ECHO_REQUEST });
wire.filter().icmp({ type: [icmp.ECHO_REPLY, icmp.TIME_EXCEEDED] });
wire.packet().ipv4({ dst }).udp({ src: 40000, dst: dns.PORT }).dns({ questions: [{ name, type: dns.TYPE_A }] });
wire.packet().ethernet({ dst: ethernet.BROADCAST }).arp({ opcode: arp.WHO_HAS, protocolDst: dst });
```

### Bluetooth

`otw('bluetooth0')` is a wire for a Bluetooth adapter, named by its capture interface the way `otw('en0')` names an Ethernet one (`otw('hci0')` is accepted as the same adapter, `bluetooth1`/`hci1` for the next). Its packets start at HCI, the interface between a host and its controller:

```javascript
import otw, { att, hcievent } from 'over-the-wire';

const wire = otw('bluetooth0');

const write = await wire.packet()
  .hci()
  .acl({ handle: 0x40 })
  .l2cap()
  .att({ opcode: att.WRITE_REQUEST, handle: 0x25, value: Buffer.from([1]) });

const notifications = wire.filter().att({ opcode: att.HANDLE_VALUE_NOTIFICATION });
```

- Layers: `HCI` (with `HCIDirection` in front in Linux captures), `HCICommand`, `HCIEvent`, `ACL`, `L2CAP`, `ATT`. An `HCIEvent` that reports advertising has `advertisingReports`: address, signal strength, name and raw data of every device heard.
- Capture files with Bluetooth link types are read and written everywhere.
- Its sockets are Bluetooth sockets, on Linux. `wire.socket().raw().hci()` is the adapter itself: commands are written to it, every event of the controller is read from it. `wire.socket().seqpacket().l2cap().connect({ address, cid: l2cap.CID_ATT })` is a connection to a device, made by the system, that carries ATT. Both are bound to the adapter of the wire.
- `wire.send(packet)` writes to the adapter through an HCI socket, so `.expect()` gets the answer of the controller:

```javascript
const scan = wire.packet().hci().hcicommand({ opcode: hcicommand.LE_SET_SCAN_ENABLE, parameters: [1, 0] });
const started = await wire.send(scan).expect(wire.filter().hcievent({ commandOpcode: hcicommand.LE_SET_SCAN_ENABLE }));

const device = await wire.socket().seqpacket().l2cap().connect({ address: '00:aa:01:01:00:01', cid: l2cap.CID_ATT });
device.write(wire.packet().att({ opcode: att.READ_REQUEST, handle: 0x03 }));
const value = (await device.expect(wire.filter().att({ opcode: att.READ_RESPONSE }))).layers.ATT.value;
```

- What the system allows differs, and the wire says so instead of failing in a strange way: `wire.supports('capture')`, `wire.supports('send')`, and a rejection with code `ENOTSUPPORTED` and the reason. Capture (`bluetooth0`) and sockets work on Linux; capture rejects with `ENODEVICE` when there is no adapter. macOS and Windows give applications no access to HCI and have no such sockets. `otw -i hci0 docs socket` prints what this system has.

`otw docs` lists the protocols, `otw docs icmp` prints the fields and constants of one.

Both come from the layer itself: the comments in its struct describe the protocol and its fields, and one `attach.docs(Layer, { constants })` call lists the constants. A layer added with `otw.registerLayer(MyLayer)` gets its namespace in `otw.protocols` and its `otw docs` page the same way.

## The `otw` command [IN DEVELOPMENT]

The package installs a command called `otw`. Without a global install it runs as `npx over-the-wire`.

```
otw [options]                    start the interactive shell
otw [options] <file> [args...]   run a script
otw docs [protocol]              describe a protocol: fields, constants, filter support
otw ports                        list the ports this machine listens on and the processes behind them

-i, --iface <name>               interface to use, otherwise chosen by the routing table
```

In the shell and in a script run through `otw`, `wire` and the protocol namespaces are global, and `import ... from 'over-the-wire'` resolves to the installed package, so the recipes run unchanged with `otw ping.js 8.8.8.8`.

The shell awaits what you type: a packet description is resolved and printed, a send is delivered. A plain assignment keeps the settled value, so after `r = wire.s(p).ex()` the name `r` is the answer, not a promise. Packets print as a one-line summary, layers as their fields:

```
otw> r.ethernet
Ethernet { dst: '8e:72:8c:0e:83:21', src: '2a:f8:9a:39:49:72', type: 2048 }
```

```
otw> wire.p.ipv4({ dst: '8.8.8.8' }).icmp()
<Packet en0 | 50 bytes | Ethernet 5c:e9:1e:9d:fc:40 > 84:aa:9c:af:3f:71 / IPv4 192.168.1.36 > 8.8.8.8 / ICMP>
otw> wire.w(_).ex(wire.f.icmp({ type: icmp.ECHO_REPLY }))
<Packet en0 | 50 bytes | Ethernet 84:aa:9c:af:3f:71 > 5c:e9:1e:9d:fc:40 / IPv4 8.8.8.8 > 192.168.1.36 / ICMP>
otw> .docs icmp
```

`.ports` lists the ports this machine listens on, the same table as `otw ports`. In a script it is `await system.getOpenPorts()`, an array of `{ protocol, family, address, port, pid, process }`.

Short names for typing: `wire.p` is `wire.packet()`, `wire.f` is `wire.filter()`, `wire.s` is `wire.socket()`, `wire.c()` is `wire.capture()`, `wire.w()` is `wire.send()`, and `.ex()` on a send is `.expect()`.

## Documentation

[Here :)](https://vaguue.github.io/over-the-wire)

## Questions or Suggestions
Feel free to open any issue in the Issues section of this repository. Currently, there are no restrictions on the format.
