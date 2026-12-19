import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { packageVersion, exposePackage } from '#lib/cli/host';
import { SCRIPTS_VERSION, catalogue } from '#lib/scripts/index';

const DEFAULT_RELEASES = 'https://github.com/vaguue/over-the-wire/releases/download/scripts';
const MANIFEST = 'scripts.json';
const SCRIPT_FILE = /^[A-Za-z][A-Za-z0-9]*\.js$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const HOME_DIRECTORY = '.otw';
const SCRIPTS_DIRECTORY = 'scripts';
const BUILT_IN = 'built in';
const FETCHED = 'fetched';

const storeError = (code, message) => {
  const err = new Error(message);
  err.code = code;
  return err;
};

const storeDirectory = () => {
  const home = process.env.OVER_THE_WIRE_HOME ?? path.join(os.homedir(), HOME_DIRECTORY);
  return path.join(home, SCRIPTS_DIRECTORY);
};

const sha256Of = (content) => {
  return crypto.createHash('sha256').update(content).digest('hex');
};

const numbersOf = (version) => {
  return String(version).split('-')[0].split('.').map(Number);
};

const isOlderThan = (version, required) => {
  const have = numbersOf(version);
  const need = numbersOf(required);

  for (let position = 0; position < Math.max(have.length, need.length); position++) {
    const difference = (have[position] ?? 0) - (need[position] ?? 0);

    if (difference !== 0) {
      return difference < 0;
    }
  }

  return false;
};

const checkedManifest = (text, source) => {
  let manifest = null;

  try {
    manifest = JSON.parse(text);
  }
  catch (err) {
    throw storeError('EMANIFEST', `${source} is not JSON: ${err.message}`);
  }

  const files = Object.entries(manifest?.files ?? {});
  const wellFormed = Number.isInteger(manifest?.version)
    && typeof manifest.minimumOtw == 'string'
    && files.length > 0
    && files.every(([name, sha256]) => SCRIPT_FILE.test(name) && typeof sha256 == 'string' && SHA256_HEX.test(sha256));

  if (!wellFormed) {
    throw storeError('EMANIFEST', `${source} is not a manifest of scripts: it needs version, minimumOtw and files with a SHA-256 for each`);
  }

  return manifest;
};

const installedManifest = (directory = storeDirectory()) => {
  const file = path.join(directory, MANIFEST);

  if (!fs.existsSync(file)) {
    return null;
  }

  return checkedManifest(fs.readFileSync(file, 'utf8'), file);
};

const downloaded = async (url, fetchUrl) => {
  const response = await fetchUrl(url);

  if (!response.ok) {
    throw storeError('EDOWNLOAD', `Could not download ${url}: ${response.status} ${response.statusText}`);
  }

  return Buffer.from(await response.arrayBuffer());
};

const fetchScripts = async ({
  releases = process.env.OVER_THE_WIRE_SCRIPTS ?? DEFAULT_RELEASES,
  directory = storeDirectory(),
  fetchUrl = fetch,
  otwVersion = packageVersion(),
  log = console.log,
} = {}) => {
  const base = releases.replace(/\/$/, '');
  const manifestBytes = await downloaded(`${base}/${MANIFEST}`, fetchUrl);
  const manifest = checkedManifest(manifestBytes.toString('utf8'), `${base}/${MANIFEST}`);
  const installed = installedManifest(directory);
  const current = Math.max(SCRIPTS_VERSION, installed?.version ?? 0);

  if (isOlderThan(otwVersion, manifest.minimumOtw)) {
    throw storeError('EOLDOTW', `Scripts ${manifest.version} need otw ${manifest.minimumOtw} or newer, this one is ${otwVersion}. Upgrade the binary first: otw upgrade`);
  }

  if (manifest.version <= current) {
    log(`Scripts are up to date: ${current}`);
    return { version: current, updated: false };
  }

  const staging = `${directory}.download`;

  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });

  try {
    for (const [name, sha256] of Object.entries(manifest.files)) {
      const content = await downloaded(`${base}/${name}`, fetchUrl);

      if (sha256Of(content) !== sha256) {
        throw storeError('ECHECKSUM', `${name} is not the file the manifest describes, nothing was installed`);
      }

      fs.writeFileSync(path.join(staging, name), content);
    }

    fs.writeFileSync(path.join(staging, MANIFEST), manifestBytes);
  }
  catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw err;
  }

  fs.rmSync(directory, { recursive: true, force: true });
  fs.renameSync(staging, directory);

  log(`Scripts ${current} -> ${manifest.version}: ${Object.keys(manifest.files).map(name => path.basename(name, '.js')).join(', ')}`);

  return { version: manifest.version, updated: true };
};

const forgetScripts = ({ directory = storeDirectory(), log = console.log } = {}) => {
  fs.rmSync(directory, { recursive: true, force: true });
  log(`Fetched scripts are forgotten, the built in set ${SCRIPTS_VERSION} is used`);
};

const usableManifest = (directory, otwVersion) => {
  const manifest = installedManifest(directory);

  if (manifest === null || manifest.version <= SCRIPTS_VERSION || isOlderThan(otwVersion, manifest.minimumOtw)) {
    return null;
  }

  return manifest;
};

const fetchedScripts = async ({ directory = storeDirectory(), otwVersion = packageVersion() } = {}) => {
  const manifest = usableManifest(directory, otwVersion);
  const scripts = {};

  if (manifest === null) {
    return { version: null, scripts };
  }

  exposePackage();

  for (const [name, sha256] of Object.entries(manifest.files)) {
    const file = path.join(directory, name);

    if (sha256Of(fs.readFileSync(file)) !== sha256) {
      throw storeError('ECHECKSUM', `${file} was changed after it was fetched. Fetch the scripts again with otw update, or go back to the built in ones with otw scripts reset`);
    }

    const loaded = await import(`${pathToFileURL(file).href}?scripts=${manifest.version}`);

    if (typeof loaded.default != 'function') {
      throw storeError('ESCRIPT', `${file} exports no function by default: a script is export default async function (wire, args) { ... }`);
    }

    scripts[path.basename(name, '.js')] = { default: loaded.default, options: loaded.options };
  }

  return { version: manifest.version, scripts };
};

const listedScripts = async (options) => {
  const { version, scripts } = await fetchedScripts(options);
  const names = [...new Set([...Object.keys(catalogue), ...Object.keys(scripts)])].sort();

  return names.map((name) => {
    return Object.hasOwn(scripts, name)
      ? { name, version, origin: FETCHED, protocols: scripts[name].options?.protocols ?? [] }
      : { name, version: SCRIPTS_VERSION, origin: BUILT_IN, protocols: catalogue[name].options?.protocols ?? [] };
  });
};

export { fetchScripts, forgetScripts, fetchedScripts, listedScripts, installedManifest, storeDirectory, checkedManifest, isOlderThan, sha256Of, DEFAULT_RELEASES, MANIFEST };
