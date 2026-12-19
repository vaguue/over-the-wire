`ping`: ICMP echo requests, one per second, with the round-trip time of each answer.

```javascript
import otw, { icmp } from 'over-the-wire';

const COUNT = 4;

const target = process.argv[2] ?? '8.8.8.8';

const wire = otw();
const capture = await wire.capture(wire.filter().icmp());

const id = Math.floor(Math.random() * 0xffff);
let received = 0;

for (let sequence = 1; sequence <= COUNT; sequence++) {
  const request = await wire.packet()
    .ipv4({ dst: target })
    .icmp({ type: icmp.ECHO_REQUEST, id, sequence });

  const reply = wire.filter()
    .ipv4({ src: target })
    .icmp({ type: icmp.ECHO_REPLY });

  const sentAt = process.hrtime.bigint();
  capture.write(request);
  const answer = await capture.expect(reply, { timeout: 1000 });

  if (answer === null) {
    console.log(`Request timeout for icmp_seq ${sequence}`);
    continue;
  }

  received++;
  const elapsedMs = Number(process.hrtime.bigint() - sentAt) / 1e6;
  const { timeToLive, totalLength, length: headerLength } = answer.layers.IPv4;

  console.log(`${totalLength - headerLength} bytes from ${target}: icmp_seq=${sequence} ttl=${timeToLive} time=${elapsedMs.toFixed(3)} ms`);

  await new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, 1000 - elapsedMs));
  });
}

console.log(`${COUNT} packets transmitted, ${received} packets received`);

capture.destroy();
```

The same thing ready-made is the script `ping`: `otw ping` as a command, with the options as `--name value`; `Scripts.ping` in the `otw` shell; `import { ping } from 'over-the-wire/scripts'` in a program. `await ping(wire, { target: '8.8.8.8', count: 4 })` gives the running script, which emits `reply` with `{ sequence, ms, timeToLive, bytes }` or `timeout` with `{ sequence }` and ends with `{ target, transmitted, received }`; its `result()` is a promise of that, `destroy()` stops it.
