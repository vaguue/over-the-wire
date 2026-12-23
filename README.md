<p align='center'>
  <img src='assets/s1.svg' width='180' alt='Hacker spider'>
</p>


# Over-the-wire [![GitHub license](https://img.shields.io/github/license/vaguue/over-the-wire?style=flat)](https://github.com/vaguue/over-the-wire/blob/main/LICENSE) [![npm](https://img.shields.io/npm/v/over-the-wire)](https://www.npmjs.com/package/over-the-wire) ![Development Status](https://img.shields.io/badge/status-in_development-orange)

<a href="https://asciinema.org/a/s0ZkJFsy7IE3RLeI" target="_blank"><img src="https://asciinema.org/a/s0ZkJFsy7IE3RLeI.svg" /></a>

```bash
$ sudo otw
otw> p = wire.p.ipv4({ dst: 'google.com' }).icmp()
<Packet eth0 | 50 bytes | Ethernet 8e:72:8c:0e:83:21 > 2a:f8:9a:39:49:72 / IPv4 172.17.0.3 > 4.158.254.48 / ICMP>
otw> r = wire.w(p).ex()
<Packet eth0 | 50 bytes | Ethernet 2a:f8:9a:39:49:72 > 8e:72:8c:0e:83:21 / IPv4 4.158.254.48 > 172.17.0.3 / ICMP>
otw> r.ipv4.src
'4.158.254.48'
```

## Overview
`over-the-wire` is a Node.js packet manipulation library supporting:
- Packet crafting and parsing
- Capturing network traffic and sending packets in all formats
- Parsing and serializing pcap and pcapng file formats
- Bluetooth
- Creating custom non-TCP/UDP socket instances
- System information like open ports, interfaces, MAC (and macchanger) in a single cross-platform format
- Cool REPL

## System Requirements
- Libpcap/WinPcap/Npcap library installed (if Wireshark is installed on your system, you are good to go)
- Node.js 18 or higher. The package is an ES module: use `import`. `require('over-the-wire')` works on Node.js versions that can load ES modules through `require` (20.19+, 22.12+) and returns the module namespace, so the callable is `require('over-the-wire').default`.
- C++ compiler and CMake, if there are no prebuilt bindings for your system

## Installation

### Node.js

```bash
npm install over-the-wire --save
```

### Single executable

On Linux and macOS:

```bash
curl -fsSL https://raw.githubusercontent.com/vaguue/over-the-wire/main/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/vaguue/over-the-wire/main/install.ps1 | iex
```

## Network interfaces and ports

`otw ifconfig` lists local interfaces. Use `otw ifconfig en0` for one interface or `otw ports` for listening ports and their processes.

Add `--json` to print an array of interfaces or ports. `otw ifconfig en0 --json` prints a single object.

```js
import { ifconfig } from 'over-the-wire';

const interfaces = ifconfig();
const en0 = ifconfig('en0'); // undefined if absent
```

## Recipes
Familiar tools rewritten as short scripts, and a few everyday tasks. They live in [`recipes/`](./recipes) and are the first chapter of the [documentation](https://vaguue.github.io/over-the-wire/):

- [`ping`](./recipes/ping.md)
- [`traceroute`](./recipes/traceroute.md)
- [`dig`](./recipes/dig.md)
- [`dns-sd -B`](./recipes/mdns.md)
- [`arping`](./recipes/arping.md)
- [`arp-scan`](./recipes/arp-scan.md)
- [`tcpdump`](./recipes/tcpdump.md)
- [`nmap -sS`](./recipes/syn-scan.md)
- [`netstat -tulpn`](./recipes/netstat.md)
- [`macchanger`](./recipes/mac-changer.md)
- [Bluetooth Low Energy devices advertising nearby](./recipes/bluetooth-advertisers.md)
- [Read a characteristic of a Bluetooth Low Energy device (`gatttool`)](./recipes/bluetooth-gatt.md)
- [Who is on the network: a picture in the terminal](./recipes/topology.md)
- [Did my handshake get an answer?](./recipes/handshake-answered.md)
- [Send a packet and wait for the reply](./recipes/send-and-wait.md)
- [Capture traffic into a pcapng file](./recipes/capture-to-file.md)
- [Read a capture file](./recipes/read-capture-file.md)
- [Craft a packet byte for byte](./recipes/craft-by-hand.md)

## Documentation

[Here :)](https://vaguue.github.io/over-the-wire)

## Questions or Suggestions
Feel free to open any issue in the Issues section of this repository. Currently, there are no restrictions on the format.
