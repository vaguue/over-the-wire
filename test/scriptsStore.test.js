import { once } from 'node:events';
import { strict as assert } from 'node:assert';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { update, forgetScripts, fetchedScripts, listedScripts, installedManifest, isOlderThan, sha256Of } from '#lib/cli/scriptsStore';
import { renderScripts } from '#lib/cli/scripts';
import { SCRIPTS_VERSION, Scripts, run } from 'over-the-wire/scripts';

const RELEASES = 'https://releases.test/scripts';
const NEWER = SCRIPTS_VERSION + 1;

const GREETING = `
import { icmp } from 'over-the-wire';

export const options = { protocols: ['ipv4', 'ipv6'] };

export function setup() {
  this.echo = icmp.ECHO_REQUEST;
}

export default async function greeting() {
  this.emit('done', { echo: this.echo });
}
`;

const PING = `
export default async function* ping() {
  yield { event: 'done', fetched: true };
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

  const first = await update({ releases: RELEASES, directory, fetchUrl: releaseOf(), otwVersion: '2.1.0', log: line => logged.push(line) });

  assert.deepEqual(first, { version: NEWER, updated: true });
  assert.deepEqual(logged, [`Scripts ${SCRIPTS_VERSION} -> ${NEWER}: greeting, ping`]);
  assert.equal(installedManifest(directory).version, NEWER);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['greeting.js', 'package.json', 'ping.js', 'scripts.json']);

  const again = await update({ releases: RELEASES, directory, fetchUrl: releaseOf(), otwVersion: '2.1.0', log: silent });

  assert.deepEqual(again, { version: NEWER, updated: false });

  const { version, scripts } = await fetchedScripts({ directory, otwVersion: '2.1.0' });

  assert.equal(version, NEWER);
  assert.deepEqual(Object.keys(scripts).sort(), ['greeting', 'ping']);
  assert.deepEqual(scripts.greeting.options, { protocols: ['ipv4', 'ipv6'] });
  assert.deepEqual(await once(run(scripts.greeting, {}), 'done'), [{ event: 'done', echo: 8 }]);
  assert.deepEqual(await once(run(scripts.ping, {}), 'done'), [{ event: 'done', fetched: true }]);

  const listed = await listedScripts({ directory, otwVersion: '2.1.0' });

  assert.equal(listed.ping, scripts.ping);
  assert.equal(listed.greeting, scripts.greeting);
  assert.deepEqual(listed.dig.options.protocols, ['ipv4']);
  assert.match(renderScripts(listed, 'ping'), /No description available\.[\s\S]*Scripts\.ping\(wire\)/);
  assert.doesNotMatch(renderScripts(listed, 'ping'), /--count|Events|run\.on/);

  forgetScripts({ directory, log: silent });

  assert.equal(installedManifest(directory), null);
  assert.deepEqual(await fetchedScripts({ directory, otwVersion: '2.1.0' }), { version: null, scripts: {} });
});

test('a file that is not the one of the manifest installs nothing, and what was there stays', async () => {
  const directory = emptyStore();

  await update({ releases: RELEASES, directory, fetchUrl: releaseOf(), otwVersion: '2.1.0', log: silent });

  await assert.rejects(
    update({ releases: RELEASES, directory, fetchUrl: releaseOf({ version: NEWER + 1, tampered: ['ping.js'] }), otwVersion: '2.1.0', log: silent }),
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
    update({ releases: RELEASES, directory, fetchUrl: releaseOf({ minimumOtw: '9.0.0' }), otwVersion: '2.1.0', log: silent }),
    { code: 'EOLDOTW' },
  );

  const older = await update({ releases: RELEASES, directory, fetchUrl: releaseOf({ version: SCRIPTS_VERSION }), otwVersion: '2.1.0', log: silent });

  assert.deepEqual(older, { version: SCRIPTS_VERSION, updated: false });
  assert.equal(fs.existsSync(directory), false);

  await assert.rejects(
    update({ releases: RELEASES, directory, fetchUrl: releaseOf({ files: { '../escape.js': PING } }), otwVersion: '2.1.0', log: silent }),
    { code: 'EMANIFEST' },
  );

  await assert.rejects(
    update({ releases: 'https://releases.test/nothing', directory, fetchUrl: releaseOf(), otwVersion: '2.1.0', log: silent }),
    { code: 'EDOWNLOAD' },
  );
});

test('a fetched set that this otw is too old for is ignored when scripts are loaded', async () => {
  const directory = emptyStore();

  await update({ releases: RELEASES, directory, fetchUrl: releaseOf({ minimumOtw: '2.1.0' }), otwVersion: '2.1.0', log: silent });

  assert.deepEqual(await fetchedScripts({ directory, otwVersion: '2.0.0' }), { version: null, scripts: {} });
});

test('the release of the scripts has every ready-made script with public imports only, and a checksum for each', () => {
  const outputDirectory = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'otw-release-')), 'build-scripts');
  const builder = fileURLToPath(import.meta.resolve('over-the-wire/package.json')).replace('package.json', path.join('scripts', 'scripts-release.js'));
  const built = spawnSync(process.execPath, [builder, outputDirectory], { encoding: 'utf8' });

  assert.equal(built.status, 0, built.stderr);

  const manifest = JSON.parse(fs.readFileSync(path.join(outputDirectory, 'scripts.json'), 'utf8'));

  assert.equal(manifest.version, SCRIPTS_VERSION);
  assert.deepEqual(Object.keys(manifest.files).map(name => path.basename(name, '.js')).sort(), Object.keys(Scripts).sort());

  for (const [name, sha256] of Object.entries(manifest.files)) {
    const content = fs.readFileSync(path.join(outputDirectory, name));

    assert.equal(sha256Of(content), sha256);
    assert.ok(!content.toString().includes('#lib/'), name);
  }
});

test('.scripts uses the same scripts as the shell, including fetched replacements', async () => {
  const directory = emptyStore();
  const command = fileURLToPath(import.meta.resolve('over-the-wire/package.json')).replace('package.json', path.join('bin', 'otw.js'));
  const env = { ...process.env, OVER_THE_WIRE_HOME: path.dirname(directory) };
  const files = {
    'ping.js': `
      export const options = {
        description: 'Custom ping.',
        protocols: ['ipv4'],
        args: { target: { required: true }, count: { default: 7 } },
        events: {
          sample: ['delay'],
          done: ['total'],
        },
      };
      export default async function ping() { throw new Error('help ran the script'); }
    `,
  };

  await update({ releases: RELEASES, directory, fetchUrl: releaseOf({ files }), log: silent });

  const shell = spawnSync(process.execPath, [command, '-i', 'lo0'], {
    env, encoding: 'utf8', input: '.scripts\n.scripts ping\n.scripts missing\n.exit\n',
  });

  assert.equal(shell.status, 0, shell.stderr);
  assert.match(shell.stdout, /ping\s+Custom ping\.\s+<target> \[--count 7\]/);
  assert.match(shell.stdout, /otw -s ping <target> \[--count 7\]/);
  assert.match(shell.stdout, /Scripts\.ping\(wire, \{ target, count: 7 \}\)/);
  assert.match(shell.stdout, /run\.on\('sample', console\.log\)/);
  assert.match(shell.stdout, /sample\s+\{ event, delay \}/);
  assert.match(shell.stdout, /done\s+\{ event, total \}/);
  const lastLine = shell.stdout.trimEnd().split('\n').at(-1);
  assert.match(lastLine, /No such script: missing\. Use \.scripts/);
  assert.doesNotMatch(shell.stdout, /--count 4|help ran the script|timeToLive/);

  const bluetooth = spawnSync(process.execPath, [command, '-i', 'hci0'], {
    env, encoding: 'utf8', input: '.scripts\n.scripts ping\n.exit\n',
  });

  assert.equal(bluetooth.status, 0, bluetooth.stderr);
  assert.match(bluetooth.stdout, /No scripts available for this wire/);
  assert.match(bluetooth.stdout, /No such script: ping/);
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
  assert.match(listed.stdout, /^ping\s+Measure round-trip time with ICMP echo requests\.\s+<target> \[--count 4\]/m);
  assert.match(listed.stdout, /\[--network \.\.\.\] \[--timeout 1000\] \[--concurrency \.\.\.\]/);
  assert.doesNotMatch(listed.stdout, /built in|fetched|No description|\x1b\[/);

  const detail = run('scripts', 'arpScan');

  assert.equal(detail.status, 0, detail.stderr);
  assert.match(detail.stdout, /otw -s arpScan -- \[--network \.\.\.\]/);
  assert.match(detail.stdout, /Scripts\.arpScan\(wire, \{ timeout: 1000 \}\)/);
  assert.match(detail.stdout, /host\s+\{ event, address, mac \}/);
  assert.match(detail.stdout, /done\s+\{ event, hosts \}/);
  assert.match(detail.stdout, /error\s+The error thrown by the script/);
  assert.match(detail.stdout, /end\s+No arguments/);
  assert.doesNotMatch(detail.stdout, /traceroute/);

  const unreachable = run('update');

  assert.notEqual(unreachable.status, 0);

  const reset = run('scripts', 'reset');

  assert.equal(reset.status, 0, reset.stderr);
  assert.match(reset.stdout, /built in set/);

  const unknown = run('scripts', 'explode');

  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /No such script: explode/);
});
