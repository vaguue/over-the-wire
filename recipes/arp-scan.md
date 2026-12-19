`arp-scan`: ask every address of the local network who has it, and print the ones that answer.

```javascript
import otw from 'over-the-wire';

const network = process.argv[2];

const wire = otw();

const answers = await wire.subnet(network).mapAsync(async (target) => {
  const request = await wire.packet().arp({ protocolDst: target });

  return wire.send(request).expect({ timeout: 1000 });
});

for (const answer of answers) {
  if (answer !== null) {
    console.log(`${answer.layers.ARP.protocolSrc} is at ${answer.layers.ARP.hardwareSrc}`);
  }
}

wire.close();
```

- `node arp-scan.js` asks the network of the interface the routing table chooses, `node arp-scan.js 192.168.1.0/24` asks that one.
- `wire.subnet('192.168.1.0/24')` is a generator of the addresses of a network, IPv4 or IPv6, the first and the last one included. `wire.subnet()` is the network of the wire's interface.
- `glob('192.168.*.1')` is the same kind of generator for a pattern, each `*` standing for every value of its part. It takes hardware addresses too: `glob('a4:c1:38:*:*:*')`. It is imported by name, `import { glob } from 'over-the-wire'`, and is a global in `otw`.
- `mapAsync()` runs the function for 256 addresses at a time and resolves with the results in the order of the addresses; `mapAsync(ask, { concurrency: 16 })` changes the limit. `eachAsync()` runs it for one address at a time. A plain `for` loop over the generator works as well.
- Any number of `expect()` wait on one interface at the same time, and each packet that arrives goes to the one it is an answer to. So a network of 256 addresses takes about a second, not a second for each address that is silent.
- An ARP packet is a `who-has` request unless `opcode` says otherwise.

The same thing ready-made is the script `arpScan`: `otw -s arpScan 192.168.1.0/24` as a command, the first argument being the same as `network` and the other options given as `--name value`; `Scripts.arpScan` in the `otw` shell; `import { arpScan } from 'over-the-wire/scripts'` in a program. `arpScan(wire, { network: '192.168.1.0/24' })` gives a [run](./scripts.md), which emits `host` with `{ address, mac }` as each one answers and `done` with `{ hosts }`; `stop()` stops it.
