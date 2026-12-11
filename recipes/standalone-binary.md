`otw` as one executable with Node.js inside: how a script for it looks, and how the binary is built.

## A script for `otw`

A script run by `otw <file>` is a function of the wire. The wire, the protocol namespaces and `docs()` are already in scope, so the script is just the function, named after the file, with no import and no `otw()`:

```javascript
function arping(wire, args) {
  const target = args[0];
  const request = wire.packet().ethernet().arp({ opcode: arp.WHO_HAS, protocolDst: target });
  wire.w(request).ex(wire.f.arp({ opcode: arp.IS_AT, protocolSrc: target })).then(console.log);
}

arping.options = { supported_os: ['linux', 'mac'] };
```

```bash
otw -i en0 arping.js -- 192.168.1.1 -timeout 1000
```

- `args` carries the positional arguments by index and the options by name: `args[0]`, `args.timeout`.
- `arping.options.supported_os` lists the systems the script runs on (`linux`, `mac`, `windows`). On another one `otw` stops with a message.
- `export default function (wire, args)` with `export const options` works too, and so does a plain script that calls `otw()` itself.

The same script runs through the binary and through `otw` installed with npm.

## What is inside the binary

Node.js, the native part of over-the-wire and the JavaScript of the library and its command line, linked together through the [Node.js embedding API](https://nodejs.org/api/embedding.html).

- `standalone/main.cxx` starts Node.js, registers the native part as a linked binding and runs the bundled script.
- `scripts/standalone-bundle.js` bundles `standalone/entry.js` with esbuild and writes it as a C++ source. Two modules are replaced on the way: `lib/bindings.js` by `standalone/bindings.js` (the linked binding instead of a `.node` file) and `lib/cli/host.js` by `standalone/host.js` (the package inside the binary instead of the one in `node_modules`, and self-update).
- `standalone/libnode.sh` builds Node.js from source as static libraries. This takes from half an hour to a few hours and is cached in CI.

## Building it

For a release, with Node.js inside:

```bash
standalone/libnode.sh "$PWD/libnode"
npm run standalone-bundle
cmake -S standalone -B build-standalone/cmake -DNODE_SOURCE_DIR="$(ls -d "$PWD"/libnode/node-v*)"
cmake --build build-standalone/cmake
sh misc/standalone/smoke.sh build-standalone/cmake/otw
```

On Linux `Dockerfile.standalone` does all of it on glibc 2.28 with libpcap inside, then checks that the result runs on a system without Node.js:

```bash
docker buildx build -f Dockerfile.standalone . --output standalone-release
```

While working on it, linking against a shared libnode is much faster, for example the one Homebrew installs:

```bash
npm run standalone-bundle
cmake -S standalone -B build-standalone/cmake \
  "-DNODE_INCLUDE_DIR=/opt/homebrew/include/node;/opt/homebrew/include" \
  "-DNODE_LIBRARY=/opt/homebrew/lib/libnode.127.dylib;/opt/homebrew/lib/libuv.dylib"
cmake --build build-standalone/cmake
```

`test/standalone.test.js` runs its standalone tests against `build-standalone/cmake/otw`, or the path in `OVER_THE_WIRE_STANDALONE`, and skips them when there is no binary.

## Building it on Windows

`otw-windows-x64.exe` is built with MSVC from the same sources. In Git Bash, with Visual Studio 2022, Python and the [Npcap SDK](https://npcap.com/#download) unpacked into `npcap`:

```bash
standalone/libnode.sh "$(pwd -W)/libnode"
npm run standalone-bundle
cmake -S standalone -B build-standalone/cmake -A x64 -DNODE_SOURCE_DIR="$(ls -d "$(pwd -W)"/libnode/node-v*)" -DPCAP_ROOT="$(pwd -W)/npcap"
cmake --build build-standalone/cmake --config Release --parallel
sh misc/standalone/smoke.sh build-standalone/cmake/Release/otw.exe
```

- `libnode.sh` clones the Node.js tag, checks that it is the pinned commit and runs `vcbuild.bat release x64 static`.
- Node.js and the C++ runtime are inside the executable. Npcap is not: it cannot be redistributed, so the user installs it, as for Wireshark.
- `wpcap.dll` and `Packet.dll` are delay-loaded from `System32\Npcap`. Without Npcap the binary still starts, and says that Npcap is missing when something needs capture.
- `otw update` moves the running executable aside as `otw.exe.old`, because Windows does not let it be overwritten.
