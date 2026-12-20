How to write a script: one file that is a command for `otw`, a function in the shell and an import in a program.

```javascript
import { icmp } from 'over-the-wire';

export const options = {
  description: 'Measure round-trip time with ICMP echo requests.',
  protocols: ['ipv4'],
  args: {
    target: { required: true },
    count: { default: 4 },
    timeout: { default: 1000 },
  },
};

export async function setup(wire) {
  this.capture = await wire.capture(wire.filter().icmp());
}

export default async function* ping(wire, { target, count, timeout }) {
  let received = 0;

  for (let sequence = 1; sequence <= count; sequence++) {
    const request = await wire.packet().ipv4({ dst: target }).icmp({ type: icmp.ECHO_REQUEST, sequence });
    const sentAt = process.hrtime.bigint();

    this.capture.write(request);

    const reply = wire.filter().ipv4({ src: target }).icmp({ type: icmp.ECHO_REPLY });
    const answer = await this.capture.expect(reply, { timeout });

    if (answer === null) {
      yield { event: 'timeout', sequence };
    }
    else {
      received++;
      yield { event: 'reply', sequence, ms: Number(process.hrtime.bigint() - sentAt) / 1e6 };
    }
  }

  yield { event: 'done', target, transmitted: count, received };
}

export function teardown() {
  this.capture?.destroy();
}
```

```bash
otw -i en0 -f ping.js 192.168.1.1 --count 2
```

```
reply { sequence: 1, ms: 1.82 }
reply { sequence: 2, ms: 1.47 }
{ target: '192.168.1.1', transmitted: 2, received: 2 }
```

## What a script exports

A script only declares. It never runs itself and imports nothing but the library; running it is the job of `otw`.

- `options.description` is a short sentence about what the script does. For ready-made scripts, `otw scripts` and `.scripts` in the shell show it alongside the usage generated from `options.args`. Use `otw scripts ping` or `.scripts ping` to see how to call one script. The shell lists only scripts that work on its wire.
- `options.protocols` lists the protocols the wire needs to speak. `options.supported_os` lists the systems the script runs on (`linux`, `mac`, `windows`).
- `options.args`: the arguments it takes, by name. `{ required: true }` marks one it cannot run without; those are also taken by position, in the order they are declared. `{ default: 4 }` is the value when it is not given. The hooks get them filled in, and without a required one `otw` prints the usage and runs nothing: `Usage: otw -f ping.js <target> [--count 4] [--timeout 1000]`. In a program the run fails with `ping needs target`.
- `setup(wire, args)`: opens what the script holds and puts it on `this`. Optional.
- `default(wire, args)`: the program. When it settles, the script is over, so it leaves nothing running behind.
- `teardown(wire, args)`: lets go of what `setup` put on `this`. Optional. It runs once, whether the script ended, failed or was stopped, and also when `setup` failed halfway, hence `this.capture?.destroy()`.

All three are declared with `function`, not as arrows, because they share `this`. `args` carries the options by name and the positional arguments by index: `args.target`, `args[0]`. On the command line they follow the file; put `--` before them when the first one is an option, so `otw` does not take it for its own.

## Two ways to write the program

- A generator, `async function*`, yields its events: `yield { event: 'reply', sequence }`. It fits a script that goes step by step, and it stops by itself at the next `yield` when the run is stopped.
- A plain `async function` emits them: `this.emit('reply', { sequence })`. It fits a script that answers to callbacks, several captures at once for example. `this.emit` works in a generator too.
- `this.signal` is an `AbortSignal` that fires when the run is stopped. Give it to whatever waits, `setTimeout(ms, undefined, { signal: this.signal })` from `node:timers/promises`, or check `this.signal.aborted` in a loop, so a stopped script does not wait out its pause or start another round.

Nothing outside the file can tell which one it is. The last event is `done`, with the summary; the function returns nothing.

## Running it

```javascript
import { once } from 'node:events';
import otw from 'over-the-wire';
import { ping } from 'over-the-wire/scripts';

const wire = otw();
const run = ping(wire, { target: '192.168.1.1' });

run.on('reply', ({ sequence, ms }) => console.log(sequence, ms));
run.on('timeout', ({ sequence }) => console.log('timeout', sequence));
run.on('done', (summary) => console.log(summary));

await once(run, 'end');
wire.close();
```

- A ready-made script called with `(wire, args)` gives a `Run`, at once, and the script is already working. Events wait until somebody listens, so none is lost between the call and the first `on`.
- A handler gets the whole event as one object, the `event` field included. `error` carries what the script threw, `end` comes last in every case.
- `run.stop()` stops it and resolves when `teardown` is over. `for await (const event of run)` reads the same events in a loop and throws what the script threw. `run.stream()` is the same as a stream.
- In the shell the ready-made scripts are in `Scripts`, with no import: `run = Scripts.ping(wire, { target: '192.168.1.1' })`, `run.on('reply', console.log)`, `run.stop()`. `.reset` stops every run, waits for the teardowns, then closes the captures and sockets.
- As a command, `otw -f ./my-script.js -- --target 192.168.1.1`, or `otw -s ping 192.168.1.1` for a ready-made one by its name, every event is printed as it arrives and `done` as the summary. Ctrl+C stops the run and lets `teardown` finish. A script that throws makes `otw` exit with an error.
- A file of your own runs in a program the same way: `import { run } from 'over-the-wire/scripts'`, `import * as mine from './my-script.js'`, `run(mine, wire, args)`.
