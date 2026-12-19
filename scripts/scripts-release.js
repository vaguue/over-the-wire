import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { version: otwVersion } = require(path.join(packageRoot, 'package.json'));

const SOURCE = path.join(packageRoot, 'lib', 'scripts');
const NOT_SCRIPTS = ['index.js', 'script.js', 'version.js'];
const VERSION_LINE = /const SCRIPTS_VERSION = (\d+);/;

const PUBLIC_NAME_OF = [
  ["'#lib/index'", "'over-the-wire'"],
  ["'#lib/scripts/script'", "'over-the-wire/scripts'"],
];

const INTERNAL_IMPORT = /from '#lib\/[^']+'/;

const forRelease = (name, source) => {
  const rewritten = PUBLIC_NAME_OF.reduce((text, [internal, published]) => text.replaceAll(internal, published), source);
  const internal = rewritten.match(INTERNAL_IMPORT);

  if (internal !== null) {
    throw new Error(`${name} imports ${internal[0]}: a ready-made script may import only #lib/index and #lib/scripts/script, because a fetched one runs outside the package`);
  }

  return rewritten;
};

const release = (outputDirectory = path.join(packageRoot, 'build-scripts')) => {
  const [, version] = fs.readFileSync(path.join(SOURCE, 'version.js'), 'utf8').match(VERSION_LINE);
  const files = {};

  fs.rmSync(outputDirectory, { recursive: true, force: true });
  fs.mkdirSync(outputDirectory, { recursive: true });

  for (const name of fs.readdirSync(SOURCE).filter(file => file.endsWith('.js') && !NOT_SCRIPTS.includes(file)).sort()) {
    const content = forRelease(name, fs.readFileSync(path.join(SOURCE, name), 'utf8'));

    fs.writeFileSync(path.join(outputDirectory, name), content);
    files[name] = crypto.createHash('sha256').update(content).digest('hex');
  }

  const manifest = { version: Number(version), minimumOtw: otwVersion, files };

  fs.writeFileSync(path.join(outputDirectory, 'scripts.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return { outputDirectory, manifest };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { outputDirectory, manifest } = release(process.argv[2]);

  console.log(`[over-the-wire] scripts ${manifest.version} for otw ${manifest.minimumOtw} and newer: ${outputDirectory}`);
}

export { release, forRelease };
