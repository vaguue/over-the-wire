# Layers

A new layer is ALWAYS made with `makeLayer` from `#lib/layers/define`, never as a hand-written class.

- The header is the struct passed to `makeLayer`, with the field docs in its comments.
- Everything else is attached to `proto`: `attach.defaults`, `attach.dispatch`, `attach.virtualField`, `attach.toObjectExtras`, and `attach.docs(Layer, { constants })` for the constants.
- `lib/layers/TCP.js` and `lib/layers/ICMP.js` are the reference.
- `lib/layers/exampleLayer.js` shows the old class layout. Do not copy it.
