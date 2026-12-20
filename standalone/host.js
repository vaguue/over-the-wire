import fs from 'node:fs';
import os from 'node:os';
import nodeModule from 'node:module';
import { spawnSync } from 'node:child_process';

import * as packageExports from '#lib/index';
import * as scriptExports from '#lib/scripts/index';

const PACKAGE_NAME = 'over-the-wire';
const SCRIPTS_NAME = 'over-the-wire/scripts';
const PACKAGE_SLOT = Symbol.for(PACKAGE_NAME);
const DEFAULT_RELEASES = 'https://github.com/vaguue/over-the-wire/releases/latest/download';
const EXECUTABLE = 0o755;

const SYSTEM_NAMES = {
  darwin: 'macos',
  linux: 'linux',
  win32: 'windows',
};

const WINDOWS = 'win32';
const WINDOWS_SUFFIX = '.exe';

let packageIsExposed = false;

const packageVersion = () => {
  return OVER_THE_WIRE_VERSION;
};

const exposedModules = {
  [PACKAGE_NAME]: packageExports,
  [SCRIPTS_NAME]: scriptExports,
};

const urlOf = (specifier) => {
  return `${specifier}:exposed`;
};

const moduleSource = (specifier) => {
  const exported = exposedModules[specifier];
  const names = Object.keys(exported).filter(name => name !== 'default');
  const source = [
    `const loaded = globalThis[Symbol.for(${JSON.stringify(PACKAGE_NAME)})][${JSON.stringify(specifier)}];`,
    `export const { ${names.join(', ')} } = loaded;`,
  ];

  if (Object.hasOwn(exported, 'default')) {
    source.push('export default loaded.default;');
  }

  return source.join('\n');
};

const exposePackage = () => {
  if (packageIsExposed) {
    return true;
  }

  const specifiers = Object.keys(exposedModules);
  const sources = new Map(specifiers.map(specifier => [urlOf(specifier), moduleSource(specifier)]));

  globalThis[PACKAGE_SLOT] = exposedModules;

  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(exposedModules, specifier)) {
        return { url: urlOf(specifier), format: 'module', shortCircuit: true };
      }

      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (sources.has(url)) {
        return { format: 'module', source: sources.get(url), shortCircuit: true };
      }

      return nextLoad(url, context);
    },
  });

  packageIsExposed = true;
  return true;
};

const importScript = (url) => {
  return import(url);
};

const releaseAsset = (platform = os.platform(), arch = os.arch()) => {
  const system = SYSTEM_NAMES[platform];

  if (system === undefined) {
    const err = new Error(`There is no standalone otw for ${platform}`);
    err.code = 'ENOTSUPPORTED';
    throw err;
  }

  return `otw-${system}-${arch}${platform === WINDOWS ? WINDOWS_SUFFIX : ''}`;
};

const replaceExecutable = (downloaded, executable, platform = os.platform()) => {
  if (platform === WINDOWS) {
    const previous = `${executable}.old`;

    fs.rmSync(previous, { force: true });
    fs.renameSync(executable, previous);
  }

  fs.renameSync(downloaded, executable);
};

const versionOf = (executable) => {
  const asked = spawnSync(executable, ['--version'], { encoding: 'utf8' });
  return asked.status === 0 ? asked.stdout.trim() : null;
};

const upgrade = async ({ log = console.log, executable = process.execPath, releases = process.env.OVER_THE_WIRE_RELEASES ?? DEFAULT_RELEASES } = {}) => {
  const url = `${releases.replace(/\/$/, '')}/${releaseAsset()}`;
  const downloaded = `${executable}.download${os.platform() === WINDOWS ? WINDOWS_SUFFIX : ''}`;

  log('[*] Updating the binary...');

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Could not download ${url}: ${response.status} ${response.statusText}`);
  }

  fs.writeFileSync(downloaded, Buffer.from(await response.arrayBuffer()), { mode: EXECUTABLE });

  const newVersion = versionOf(downloaded);

  if (newVersion === null) {
    fs.rmSync(downloaded, { force: true });
    throw new Error(`What was downloaded from ${url} does not run on this system, the current binary is kept`);
  }

  replaceExecutable(downloaded, executable);
  log(`[*] ${packageVersion()} -> ${newVersion}. It takes effect the next time otw starts.`);

  return true;
};

export { packageVersion, exposePackage, importScript, upgrade, releaseAsset, replaceExecutable };
