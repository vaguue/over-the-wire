# Layers

A new layer is ALWAYS made with `makeLayer` from `#lib/layers/define`, never as a hand-written class.

- The header is the struct passed to `makeLayer`, with the field docs in its comments.
- Everything else is attached to `proto`: `attach.defaults`, `attach.dispatch`, `attach.virtualField`, `attach.toObjectExtras`, and `attach.docs(Layer, { constants })` for the constants.
- `lib/layers/TCP.js` and `lib/layers/ICMP.js` are the reference.
- `lib/layers/exampleLayer.js` shows the old class layout. Do not copy it.

# Scripts

A script in `lib/scripts/` only exports an interface: `options`, `setup`, `default`, `teardown`. `recipes/scripts.md` is the format in full, `lib/scripts/discovery.js` is the reference.

- A script never runs itself and imports only `#lib/index`. Nothing from `#lib/scripts/`, no `run`, no `Run`, no helper of the engine.
- The three hooks take `(wire, args)` and share state through `this`. They are declared with `function`, `async function` or `async function*`, never as arrows.
- Arguments are declared in `options.args`, `{ required: true }` or `{ default: value }`. No defaults in the signature of a hook and no check of its own for a missing argument: the runtime fills them in and refuses to run without a required one.
- `setup` puts resources on `this` and returns nothing. `teardown` releases them and has to survive a `setup` that failed halfway.
- `default` is either an `async function*` that yields `{ event, ...data }` or an `async function` that calls `this.emit(event, data)`. A step-by-step script is a generator; a script driven by callbacks emits.
- A script that pauses or loops for long gives `this.signal` to what it waits on, so `stop()` takes effect at once.
- `default` returns nothing. The summary is the last event, `done`. When `default` settles nothing of the script is still running.
- Only the script itself is exported: no helpers, and no exports gathered at the bottom of the file.
- Running is the runtime's job, `lib/scripts/runtime.js`. A new script is added to `lib/scripts/catalogue.js`, which the shell and `otw <name>` read, and gets one line in `lib/scripts/index.js`, the fixed list of the library.
