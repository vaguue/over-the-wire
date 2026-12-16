`arp-scan`: ask every address of a local network at once who has it, and print the ones that answer.

```javascript
import otw, { arp } from 'over-the-wire';

const network = process.argv[2];

const wire = otw();

const ask = async (target) => {
  const request = await wire.packet().arp({ opcode: arp.WHO_HAS, protocolDst: target });
  const answer = await wire.send(request).expect({ timeout: 1000 });

  return { target, answer };
};

const asked = [];

for (const target of wire.addressesIn(network)) {
  asked.push(ask(target));
}

for (const { target, answer } of await Promise.all(asked)) {
  if (answer !== null) {
    console.log(`${target} is at ${answer.layers.ARP.hardwareSrc}`);
  }
}

wire.close();
```

- `node arp-scan.js 192.168.1.0/24` asks `192.168.1.0` to `192.168.1.255`.
- `wire.addressesIn('192.168.1.0/24')` is a generator of the addresses of a network, IPv4 or IPv6, the first and the last one included. It makes them one at a time, so a `for` loop over a large network can stop early. It is also exported by name: `import { addressesIn } from 'over-the-wire'`.
- Any number of `expect()` wait on one interface at the same time. Each packet that arrives goes to one of them: the first one, in the order they were called, that it is an answer to.
- The loop does not await `ask()`, so all the requests leave together and every one waits its own second: the whole scan takes about a second. With `await ask(target)` inside the loop the same calls wait for every silent address in turn.
