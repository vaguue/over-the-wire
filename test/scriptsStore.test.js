import { strict as assert } from 'node:assert';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { fetchScripts, forgetScripts, fetchedScripts, listedScripts, installedManifest, isOlderThan, sha256Of } from '#lib/cli/scriptsStore';
import { SCRIPTS_VERSION, catalogue } from 'over-the-wire/scripts';

const RELEASES = 'https://releases.test/scripts';
const NEWER = SCRIPTS_VERSION + 1;

const GREETING = `
import { icmp } from 'over-the-wire';
import { Script } from 'over-the-wire/scripts';

export const options = { protocols: ['ipv4', 'ipv6'] };

export default async function greeting() {
  const running = new Script('greeting');

  setImmediate(() => {
    running.end({ echo: icmp.ECHO_REQUEST });
  });

  return running;
}
`;

const PING = `
import { Script } from 'over-the-wire/scripts';

export default async function ping() {
  const running = new Script('ping');

  setImmediate(() => {
    running.end({ fetched: true });
  });

  return running;
}
`;

const releaseOf = ({ version = NEWER, minimumOtw = '2.0.0', files = { 'greeting.js': GREETING, 'ping.js': PING }, tampered = [] } = {}) => {
  const manifest = {
    version,
    minimumOtw,
    files: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, sha256Of(Buffer.from(content))])),
  };

  const served = new Map([[`${RELEASES}/scripts.json`, JSON.stringify(manifest)]]);

  for (const [name, content] of Object.entries(files)) {
    served.set(`${RELEASES}/${name}`, tampered.includes(name) ? `${content}\n// changed on the way` : content);
  }

  return async (url) => {
    const body = served.get(url);

    return {
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      statusText: body === undefined ? 'Not Found' : 'OK',
      arrayBuffer: async () => Buffer.from(body),
    };
  };
};

const emptyStore = () => {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'otw-scripts-')), 'scripts');
};

const silent = () => {};

test('versions compare by their numbers', () => {
  assert.equal(isOlderThan('2.0.0', '2.1.0'), true);
  assert.equal(isOlderThan('2.1.0', '2.1.0'), false);
  assert.equal(isOlderThan('2.10.0', '2.9.0'), false);
  assert.equal(isOlderThan('2.1.0-beta.1', '2.1.0'), false);
});

test('update fetches a newer set, checks every file and the fetched scripts take the place of the built in ones', async () => {
  const directory = emptyStore();
  const logged = [];

  const first = await fetchScripts({ releases: RELEASES, directory, fetchUrl: releaseOf(), otwVersion: '2.1.0', log: line => logged.push(line) });

  assert.deepEqual(first, { version: NEWER, updated: true });
  assert.deepEqual(logged, [`Scripts ${SCRIPTS_VERSION} -> ${NEWER}: greeting, ping`]);
  assert.equal(installedManifest(directory).version, NEWER);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['greeting.js', 'ping.js', 'scripts.json']);

  const again = await fetchScripts({ releases: RELEASES, directory, fetchUrl: releaseOf(), otwVersion: '2.1.0', log: silent });

  assert.deepEqual(again, { version: NEWER, updated: false });

  const { version, scripts } = await fetchedScripts({ directory, otwVersion: '2.1.0' });

  assert.equal(version, NEWER);
  assert.deepEqual(Object.keys(scripts).sort(), ['greeting', 'ping']);
  assert.deepEqual(scripts.greeting.options, { protocols: ['ipv4', 'ipv6'] });
  assert.deepEqual(await (await scripts.greeting.default({})).result(), { echo: 8 });
  assert.deepEqual(await (await scripts.ping.default({})).result(), { fetched: true });

  const listed = await listedScripts({ directory, otwVersion: '2.1.0' });

  assert.deepEqual(listed.find(({ name }) => name === 'ping'), { name: 'ping', version: NEWER, origin: 'fetched', protocols: [] });
  assert.deepEqual(listed.find(({ name }) => name === 'dig'), { name: 'dig', version: SCRIPTS_VERSION, origin: 'built in', protocols: ['ipv4'] });

  forgetScripts({ directory, log: silent });

  assert.equal(installedManifest(directory), null);
  assert.deepEqual(await fetchedScripts({ directory, otwVersion: '2.1.0' }), { version: null, scripts: {} });
});

test('a file that is not the one of the manifest installs nothing, and what was there stays', async () => {
  const directory = emptyStore();

  await fetchScripts({ releases: RELEASES, directory, fetchUrl: releaseOf(), otwVersion: '2.1.0', log: silent });

  await assert.rejects(
    fetchScripts({ releases: RELEASES, directory, fetchUrl: releaseOf({ version: NEWER + 1, tampered: ['ping.js'] }), otwVersion: '2.1.0', log: silent }),
    { code: 'ECHECKSUM', message: 'ping.js is not the file the manifest describes, nothing was installed' },
  );

  assert.equal(installedManifest(directory).version, NEWER);
  assert.equal(fs.existsSync(`${directory}.download`), false);

  fs.appendFileSync(path.join(directory, 'ping.js'), '\n// edited on this machine');

  await assert.rejects(fetchedScripts({ directory, otwVersion: '2.1.0' }), { code: 'ECHECKSUM' });
});

test('a set that needs a newer otw, an older set and a manifest that is not one are refused', async () => {
  const directory = emptyStore();

  await assert.rejects(
    fetchScripts({ releases: RELEASES, directory, fetchUrl: releaseOf({ minimumOtw: '9.0.0' }), otwVersion: '2.1.0', log: silent }),
    { code: 'EOLDOTW' },
  );

  const older = await fetchScripts({ releases: RELEASES, directory, fetchUrl: releaseOf({ version: SCRIPTS_VERSION }), otwVersion: '2.1.0', log: silent });

  assert.deepEqual(older, { version: SCRIPTS_VERSION, updated: false });
  assert.equal(fs.existsSync(directory), false);

  await assert.rejects(
    fetchScripts({ releases: RELEASES, directory, fetchUrl: releaseOf({ files: { '../escape.js': PING } }), otwVersion: '2.1.0', log: silent }),
    { code: 'EMANIFEST' },
  );

  await assert.rejects(
    fetchScripts({ releases: 'https://releases.test/nothing', directory, fetchUrl: releaseOf(), otwVersion: '2.1.0', log: silent }),
    { code: 'EDOWNLOAD' },
  );
});

test('a fetched set that this otw is too old for is ignored when scripts are loaded', async () => {
  const directory = emptyStore();

  await fetchScripts({ releases: RELEASES, directory, fetchUrl: releaseOf({ minimumOtw: '2.1.0' }), otwVersion: '2.1.0', log: silent });

  assert.deepEqual(await fetchedScripts({ directory, otwVersion: '2.0.0' }), { version: null, scripts: {} });
});

test('the release of the scripts has every ready-made script with public imports only, and a checksum for each', () => {
  const outputDirectory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'otw-release-')), 'build-scripts');
  const builder = fileURLToPath(import.meta.resolve('over-the-wire/package.json')).replace('package.json', path.join('scripts', 'scripts-release.js'));
  const built = spawnSync(process.execPath, [builder, outputDirectory], { encoding: 'utf8' });

  assert.equal(built.status, 0, built.stderr);

  const manifest = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'scripts.json'), 'utf8'));

  assert.equal(manifest.version, SCRIPTS_VERSION);
  assert.deepEqual(Object.keys(manifest.files).map(name => path.basename(name, '.js')).sort(), Object.keys(catalogue).sort());

  for (const [name, sha256] of Object.entries(manifest.files)) {
    const content = fs.readFileSync(path.join(outputDirectory, name));

    assert.equal(sha256Of(content), sha256);
    assert.ok(!content.toString().includes('#lib/'), name);
  }
});

test('otw update, otw scripts and otw scripts reset work on the store of this user', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'otw-home-'));
  const command = fileURLToPath(import.meta.resolve('over-the-wire/package.json')).replace('package.json', path.join('bin', 'otw.js'));
  const env = { ...process.env, OVER_THE_WIRE_HOME: home, OVER_THE_WIRE_SCRIPTS: 'http://127.0.0.1:1/scripts' };

  const run = (...commandArguments) => {
    return spawnSync(process.execPath, [command, ...commandArguments], { env, encoding: 'utf8' });
  };

  const listed = run('scripts');

  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(`^ping\\s+${SCRIPTS_VERSION}\\s+built in\\s+ipv4$`, 'm'));

  const unreachable = run('update');

  assert.notEqual(unreachable.status, 0);

  const reset = run('scripts', 'reset');

  assert.equal(reset.status, 0, reset.stderr);
  assert.match(reset.stdout, /built in set/);

  const unknown = run('scripts', 'explode');

  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /otw scripts takes update or reset, not explode/);
});
