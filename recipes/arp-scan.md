`arp-scan`: ask every address of a local network at once who has it, and print the ones that answer.

```javascript
import otw, { arp } from 'over-the-wire';

const network = process.argv[2];
const HOSTS = 254;

const wire = otw();

const ask = async (target) => {
  const request = await wire.packet().arp({ opcode: arp.WHO_HAS, protocolDst: target });
  const answer = await wire.send(request).expect({ timeout: 1000 });

  return { target, answer };
};

const targets = Array.from({ length: HOSTS }, (unused, index) => `${network}.${index + 1}`);
const asked = await Promise.all(targets.map(ask));

for (const { target, answer } of asked) {
  if (answer !== null) {
    console.log(`${target} is at ${answer.layers.ARP.hardwareSrc}`);
  }
}

wire.close();
```

- `node arp-scan.js 192.168.1` asks `192.168.1.1` to `192.168.1.254`.
- Any number of `expect()` wait on one interface at the same time. Each packet that arrives goes to one of them: the first one, in the order they were called, that it is an answer to.
- All the requests leave together and every one waits its own second, so the whole scan takes about a second, not a second for each address that is silent.
- Awaited one after another in a loop, the same calls wait for every silent address in turn.
