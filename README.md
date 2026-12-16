<p align='center'>
  <img src='assets/s1.svg' width='180' alt='Hacker spider'>
</p>


# Over-the-wire [![GitHub license](https://img.shields.io/github/license/vaguue/over-the-wire?style=flat)](https://github.com/vaguue/over-the-wire/blob/main/LICENSE) [![npm](https://img.shields.io/npm/v/over-the-wire)](https://www.npmjs.com/package/over-the-wire) ![Development Status](https://img.shields.io/badge/status-in_development-orange)

*The project is currently under active development.*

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
- Creating custom non-TCP/UDP socket instances

## System Requirements
- Libpcap/WinPcap/Npcap library installed (if Wireshark is installed on your system, you are good to go)
- Node.js 18 or higher. The package is an ES module: use `import`. `require('over-the-wire')` works on Node.js versions that can load ES modules through `require` (20.19+, 22.12+) and returns the module namespace, so the callable is `require('over-the-wire').default`.
- C++ compiler and CMake, if there are no prebuilt bindings for your system

Prebuilt bindings are published for Linux (glibc 2.28 or newer and musl, x64 and arm64), macOS 11 or newer (arm64 and x64) and Windows (x64). One binary serves every supported Node.js version. The Linux binaries carry their own libpcap, so nothing has to be installed next to them. When a prebuilt binary is missing or does not load, the install step says why and builds from source. `OVER_THE_WIRE_PREBUILDS` points the install step at a mirror of the release assets.

## Installation

```bash
npm install over-the-wire --save
```

### Single executable

`otw` also exists as one executable with Node.js inside, for machines where installing Node.js is not an option.

| | |
|---|---|
| Linux | x64 or arm64, glibc 2.28 or newer. Nothing else has to be installed. |
| macOS | arm64 or x64. Nothing else has to be installed. |
| Windows | x64. Capturing and sending need [Npcap](https://npcap.com) installed; without it the shell and `otw docs` still run. |

On Linux and macOS:

```bash
curl -fsSL https://raw.githubusercontent.com/vaguue/over-the-wire/main/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/vaguue/over-the-wire/main/install.ps1 | iex
```

To check the installation:

```
$ otw --version
$ sudo otw
otw> r = wire.w(wire.p.ipv4({ dst: 'github.com' }).icmp()).ex()
```

It is the same command with the same API: the shell, the script runner and `otw docs`. `import ... from 'over-the-wire'` resolves to what is inside the executable. `otw update`, or `.update` in the shell, replaces it with the latest release.

## Recipes
Familiar tools rewritten as short scripts, and a few everyday tasks. They live in [`recipes/`](./recipes) and are the first chapter of the [documentation](https://vaguue.github.io/over-the-wire/):

- [`ping`](./recipes/ping.md)
- [`traceroute`](./recipes/traceroute.md)
- [`dig`](./recipes/dig.md)
- [`dns-sd -B`](./recipes/mdns.md)
- [`arping`](./recipes/arping.md)
- [`arp-scan`](./recipes/arp-scan.md)
- [`tcpdump`](./recipes/tcpdump.md)
- [HTTP over a TCP socket](./recipes/http.md)
- [HTTP over UDP](./recipes/http-over-udp.md)
- [An intercepting HTTP proxy](./recipes/http-proxy.md)
- [HTTPS: a TLS session under an HTTP session](./recipes/https.md)
- [`nmap -sS`](./recipes/syn-scan.md)
- [`netstat -tulpn`](./recipes/netstat.md)
- [Bluetooth Low Energy devices advertising nearby](./recipes/bluetooth-advertisers.md)
- [Read a characteristic of a Bluetooth Low Energy device (`gatttool`)](./recipes/bluetooth-gatt.md)
- [Did my handshake get an answer?](./recipes/handshake-answered.md)
- [Send a packet and wait for the reply](./recipes/send-and-wait.md)
- [Capture traffic into a pcapng file](./recipes/capture-to-file.md)
- [Read a capture file](./recipes/read-capture-file.md)
- [Craft a packet byte for byte](./recipes/craft-by-hand.md)
- [Scripts for `otw`, and building it as a single binary](./recipes/standalone-binary.md)

## Documentation

[Here :)](https://vaguue.github.io/over-the-wire)

## Questions or Suggestions
Feel free to open any issue in the Issues section of this repository. Currently, there are no restrictions on the format.
