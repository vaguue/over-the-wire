`macchanger`, or the `mac.changer` module of bettercap: give an interface another MAC address, work under it, put the old one back.

```javascript
import otw from 'over-the-wire';

const wire = otw();

const { iface, was, now } = await wire.changeMac();
console.log(`${iface}: ${was} -> ${now}`);

const probe = await wire.packet().ipv4({ dst: '1.1.1.1' }).icmp();
console.log(`packets now leave from ${probe.layers.Ethernet.src}`);

await wire.restoreMac();

wire.close();
```

`wire.changeMac()` makes a random address: unicast and locally administered, so it is never one a vendor gave to a real device. To choose the address pass it: `wire.changeMac('02:00:00:aa:bb:cc')`. To change another interface than the one of the wire: `wire.changeMac({ iface: 'eth1', address })`. `wire.mac()` tells what the interface has now, the permanent address of the hardware and the address the wire found before its first change.

`wire.restoreMac()` goes back to the address the wire found. A wire that changed nothing goes back to the permanent address of the hardware, when the system tells it: a virtual interface has none. Nothing is restored on its own, not by `wire.close()` and not when the process ends.

The same from the command line, and in the shell `wire.changeMac()` is already there:

```
otw mac                        # eth0: 3c:22:fb:10:20:30 (permanent 3c:22:fb:10:20:30)
otw mac random                 # eth0: 3c:22:fb:10:20:30 -> 5e:0d:91:7a:c4:12
otw mac 02:00:00:aa:bb:cc
otw mac restore
otw -i eth1 mac random
```

Without a wire the same calls are in `system`: `system.getMac(iface)`, `system.permanentMac(iface)`, `system.setMac(iface, address)`, `system.randomMac()`.

What to expect from the system:

- It needs root. Without it the call fails with `EPERM`.
- Linux and macOS only: on Windows it fails with `ENOTSUPPORTED`.
- Some Linux drivers take a new address only while the interface is down, and fail with `EBUSY`. Bring it down, change, bring it up. Taking an interface down drops its routes.
- On macOS Wi-Fi the address can usually be changed only while the interface is on and not joined to a network, and joining a network may give it the private address of that network again.
- macOS can hide the current address from a process and answer `02:00:00:00:00:00` instead: `current` and `was` are then `null`, and `otw mac` prints `unknown`. The permanent address is still told.
- The connections that were open keep going to the old address until the neighbours learn the new one. An address taken from DHCP was given to the old MAC: ask for a new lease.
