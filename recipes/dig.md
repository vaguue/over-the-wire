`dig`: a DNS query sent straight to a resolver, with the answer section printed.

```javascript
import otw, { dns } from 'over-the-wire';

const name = process.argv[2] ?? 'example.com';
const resolver = process.argv[3] ?? '8.8.8.8';

const wire = otw();

const query = await wire.packet()
  .ipv4({ dst: resolver })
  .udp()
  .dns({ questions: [{ name, type: dns.TYPE_A }] });

const sentAt = Date.now();
const answer = await wire.send(query).expect({ timeout: 2000 });

if (answer === null || answer.layers.DNS === undefined) {
  console.log(';; no response from the resolver');
}
else {
  const { answers, rcode } = answer.layers.DNS;

  console.log(`;; status: ${rcode}, answers: ${answers.length}, query time: ${Date.now() - sentAt} ms`);

  for (const record of answers) {
    console.log(`${record.name}\t${record.ttl}\tIN\t${record.type}\t${record.rdata}`);
  }
}

wire.close();
```

- The query names only the resolver and the question. The UDP layer goes to port 53 because DNS follows it, and the query asks for recursion. Awaited, it leaves from a random port with a random identifier.
- `expect()` without a filter waits for the answer to what was sent: a response from the resolver, between the same ports, with the identifier of the query. An ICMP error about the query ends the wait as well, and then there is no DNS layer in the answer.
- The host has no socket on the source port, so it answers the resolver's reply with an ICMP "port unreachable". That is harmless here.

The same thing ready-made is the script `dig`: `otw -s dig example.com` as a command, the first argument being the same as `name` and the other options given as `--name value`; `Scripts.dig` in the `otw` shell; `import { dig } from 'over-the-wire/scripts'` in a program. `dig(wire, { name: 'example.com' })` gives a [run](./scripts.md), which emits `answer` with the `record` for every record and `done` with `{ name, resolver, rcode, answers, ms }`; `stop()` stops it.
