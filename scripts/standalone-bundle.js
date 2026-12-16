import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const BYTES_PER_LINE = 32;
const EMBEDDED_NODE = 'node22';

const require = createRequire(import.meta.url);
const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { version } = require(path.join(packageRoot, 'package.json'));

const replacedInStandalone = new Map([
  [path.join(packageRoot, 'lib', 'bindings.js'), path.join(packageRoot, 'standalone', 'bindings.js')],
  [path.join(packageRoot, 'lib', 'cli', 'host.js'), path.join(packageRoot, 'standalone', 'host.js')],
]);

const standaloneModules = {
  name: 'standalone-modules',
  setup(bundler) {
    bundler.onLoad({ filter: /\.js$/ }, ({ path: loaded }) => {
      const replacement = replacedInStandalone.get(loaded);

      if (replacement === undefined) {
        return null;
      }

      return { contents: fs.readFileSync(replacement, 'utf8'), resolveDir: path.dirname(replacement), loader: 'js' };
    });
  },
};

const asCxxSource = (script) => {
  const bytes = Buffer.from(script, 'utf8');
  const lines = [];

  for (let offset = 0; offset < bytes.length; offset += BYTES_PER_LINE) {
    lines.push(`  ${Array.from(bytes.subarray(offset, offset + BYTES_PER_LINE)).join(', ')},`);
  }

  return [
    '#include <cstddef>',
    '',
    'extern const unsigned char overTheWireBundle[] = {',
    ...lines,
    '};',
    '',
    `extern const size_t overTheWireBundleLength = ${bytes.length};`,
    '',
  ].join('\n');
};

const bundle = async (outputDirectory = path.join(packageRoot, 'build-standalone')) => {
  const result = await build({
    entryPoints: [path.join(packageRoot, 'standalone', 'entry.js')],
    absWorkingDir: packageRoot,
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: EMBEDDED_NODE,
    legalComments: 'none',
    plugins: [standaloneModules],
    banner: {
      js: "const importMetaUrl = require('node:url').pathToFileURL(process.execPath).href;",
    },
    define: {
      OVER_THE_WIRE_VERSION: JSON.stringify(version),
      'import.meta.url': 'importMetaUrl',
    },
  });

  const [{ text }] = result.outputFiles;

  fs.mkdirSync(outputDirectory, { recursive: true });
  fs.writeFileSync(path.join(outputDirectory, 'bundle.js'), text);
  fs.writeFileSync(path.join(outputDirectory, 'bundle.cxx'), asCxxSource(text));

  console.log(`[over-the-wire] ${path.join(outputDirectory, 'bundle.cxx')} (${text.length} characters of script)`);
};

await bundle(process.argv[2]);
