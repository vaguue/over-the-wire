`dns-sd -B`: ask the local network which services it offers, over Multicast DNS, and print who answers.

```javascript
import otw, { mdns } from 'over-the-wire';

const service = process.argv[2] ?? mdns.ALL_SERVICES;
const LISTEN_FOR_MS = 3000;

const wire = otw();
const capture = await wire.capture(wire.filter().udp({ port: mdns.PORT }));
const responses = wire.filter().mdns({ qr: 1 });

const query = await wire.packet()
  .ipv4({ dst: mdns.ADDRESS_IPV4, timeToLive: mdns.HOP_LIMIT })
  .udp({ src: mdns.PORT, dst: mdns.PORT })
  .mdns({ questions: [{ name: service, type: mdns.TYPE_PTR }] });

const seen = new Set();
const found = [];

capture.on('data', (packet) => {
  if (!responses.matches(packet)) {
    return;
  }

  const { answers, additional } = packet.layers.MDNS;
  const from = (packet.layers.IPv4 ?? packet.layers.IPv6).src;

  for (const record of [...answers, ...additional]) {
    const isNew = !seen.has(`${record.type} ${record.name} ${record.rdata}`);

    seen.add(`${record.type} ${record.name} ${record.rdata}`);

    if (isNew && record.type === mdns.TYPE_PTR && record.name === service) {
      found.push(record.rdata);
      console.log(`${from}\t${record.rdata}`);
    }

    if (isNew && record.type === mdns.TYPE_SRV) {
      console.log(`  ${record.name} is at ${record.rdata.target}:${record.rdata.port}`);
    }
  }
});

capture.write(query);

setTimeout(() => {
  console.log(`${found.length} found`);
  capture.destroy();
}, LISTEN_FOR_MS);
```

```
$ sudo node mdns.js
192.168.1.20	_airplay._tcp.local
192.168.1.31	_ipp._tcp.local
192.168.1.31	_http._tcp.local
3 found
$ sudo node mdns.js _ipp._tcp.local
192.168.1.31	Hall\.Printer._ipp._tcp.local
  Hall\.Printer._ipp._tcp.local is at hall.local:631
1 found
```

- `mdns.ALL_SERVICES` is the name every responder answers with the types of service it offers. Asking for one of those types gives the instances, and a responder usually sends the SRV record with the host and the port along, among the answers or in `additional`.
- A question with `unicastResponse: true` asks for the answer to come back to the asker alone and not to the group.
- A record with `cacheFlush` replaces what the listeners knew under that name; a record with `ttl` 0 (`mdns.TTL_GOODBYE`) withdraws it.
- A dot inside a label is read as `\.`: an instance called `Hall.Printer` is the name `Hall\.Printer._ipp._tcp.local`.
- The query goes out through the capture device, so the machine that runs the script does not hear it itself: its own services are not in the list.
