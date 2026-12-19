`otw` as one executable with Node.js inside: how a script for it looks, and how the binary is built.

## A script for `otw`

A script run by `otw <file>` is an ES module in the format of k6: it exports the function to run by default, and its settings as `options`. `otw` makes the wire from its own arguments and calls the function with it.

```javascript
import { arp } from 'over-the-wire';

export const options = {
  supported_os: ['linux', 'mac'],
};

export default async function (wire, args) {
  const target = args[0];
  const request = await wire.packet().arp({ opcode: arp.WHO_HAS, protocolDst: target });
  const answer = await wire.send(request).expect({ timeout: args.timeout ?? 1000 });

  console.log(answer === null ? `no answer from ${target}` : `${target} is at ${answer.layers.ARP.hardwareSrc}`);
  wire.close();
}
```

```bash
otw -i en0 arping.js -- 192.168.1.1 -timeout 1000
```

- `export default` is the only function `otw` calls, with `(wire, args)`. Whatever else the module declares or exports is its own business. A default export that is not a function is an error.
- `wire` is the wire of `otw -i <interface>`. `args` carries the positional arguments by index and the options by name: `args[0]`, `args.timeout`.
- `options.supported_os` lists the systems the script runs on (`linux`, `mac`, `windows`). On another one `otw` stops with a message before the function is called.
- `import ... from 'over-the-wire'` gives the library inside `otw`, also in the binary, where there is no `node_modules`.
- A module with no default export is a plain script: it runs top to bottom and makes its own wire with `otw()`.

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
- `otw upgrade` moves the running executable aside as `otw.exe.old`, because Windows does not let it be overwritten.
- The ready-made scripts (`Scripts.ping`, `Scripts.discovery`, ...) have a release of their own. `otw update`, or `.update` in the shell, fetches the latest set into `~/.otw/scripts` without touching the binary; `otw scripts` lists what is used and where it comes from, `otw scripts reset` goes back to the set built into the binary. The files come from the `scripts` release of the repository and each one is checked against the SHA-256 of its manifest, when it is fetched and every time it is loaded. Nothing is fetched unless `update` is typed. A fetched set that is older than the built in one, or needs a newer `otw`, is ignored.
- `npm run scripts-release` writes that set to `build-scripts/`: every file of `lib/scripts` with its imports turned into the public ones, and `scripts.json`. Publishing is `gh release upload scripts build-scripts/* --clobber`, after raising `SCRIPTS_VERSION` in `lib/scripts/version.js`.
- A ready-made script is a file in the format of any script for `otw`: `export const options` and `export default async function (wire, args)`. In `options`, `protocols` names what it works over (`ipv4`, `ipv6`, `ethernet`, `bluetooth`) and `supported_os` the systems. `otw ping --target 8.8.8.8` refuses to run it on a wire that speaks none of them, and in the shell `Scripts` has only the scripts the shell's own wire can run: with `otw -i hci0` there is no `Scripts.ping`. Called as a function in a program it is not checked.
