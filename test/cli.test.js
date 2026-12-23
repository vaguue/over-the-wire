import { once } from 'node:events';
import { inspect } from 'node:util';
import { strict as assert } from 'node:assert';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { Wire, ifconfig, protocols } from 'over-the-wire';
import { main, packageVersion, drawTopology } from '#lib/cli/main';
import { renderDocs } from '#lib/cli/docs';
import { renderInterfaces } from '#lib/cli/ifconfig';
import { paintWith, renderJson } from '#lib/cli/style';
import { startRepl } from '#lib/cli/repl';
import { banner } from '#lib/cli/logo';
import { run as runScriptModule } from 'over-the-wire/scripts';
import { active as activeRuns } from '#lib/scripts/runtime';

const command = fileURLToPath(import.meta.resolve('over-the-wire/package.json')).replace('package.json', path.join('bin', 'otw.js'));

const run = (...args) => {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.FORCE_COLOR;

  return spawnSync(process.execPath, [command, ...args], { encoding: 'utf8', env });
};

const recordingHandlers = () => {
  const calls = [];

  return {
    calls,
    openShell: (request) => {
      calls.push(['shell', request]);
    },
    runScript: (request) => {
      calls.push(['script', request]);
    },
    printDocs: (request) => {
      calls.push(['docs', request]);
    },
    printPorts: () => {
      calls.push(['ports']);
    },
    drawTopology: (request) => {
      calls.push(['topology', request]);
    },
    changeMac: (request) => {
      calls.push(['mac', request]);
    },
  };
};

test('arguments before the first positional belong to otw, the rest to the script given with -f', async () => {
  const handlers = recordingHandlers();

  await main(['-i', 'en0', '-f', 'script.js', '8.8.8.8', '-i', 'x', '--help', '--count=4'], handlers);
  await main(['--script', 'ping', '--', '--target', '8.8.8.8'], handlers);
  await main(['-s', 'ping', '8.8.8.8'], handlers);
  await main(['--iface=eth0'], handlers);
  await main([], handlers);
  await main(['docs', 'icmp'], handlers);
  await main(['docs'], handlers);
  await main(['ports'], handlers);
  await main(['-i', 'hci0', 'docs', 'socket'], handlers);
  await main(['topology', 'capture.pcapng'], handlers);

  assert.deepEqual(handlers.calls, [
    ['script', { iface: 'en0', file: 'script.js', readyMade: false, scriptArguments: ['8.8.8.8', '-i', 'x', '--help', '--count=4'] }],
    ['script', { iface: null, file: 'ping', readyMade: true, scriptArguments: ['--target', '8.8.8.8'] }],
    ['script', { iface: null, file: 'ping', readyMade: true, scriptArguments: ['8.8.8.8'] }],
    ['shell', { iface: 'eth0' }],
    ['shell', { iface: null }],
    ['docs', { protocol: 'icmp', iface: null }],
    ['docs', { protocol: undefined, iface: null }],
    ['ports'],
    ['docs', { protocol: 'socket', iface: 'hci0' }],
    ['topology', { file: 'capture.pcapng' }],
  ]);

  await assert.rejects(main(['script.js'], handlers), { code: 'EUSAGE', message: 'Unknown command: script.js' });
  await assert.rejects(main(['-f', 'script.js', '-s', 'ping'], handlers), { code: 'EUSAGE' });
  await assert.rejects(main(['--nope'], handlers), { code: 'EUSAGE' });
  await assert.rejects(main(['-i'], handlers), { code: 'EUSAGE' });
});

test('docs describe every protocol', () => {
  const index = renderDocs();

  for (const protocol of Object.values(protocols)) {
    assert.ok(index.includes(protocol.name));

    const page = renderDocs(protocol.name);

    assert.ok(page.includes(protocol.title));

    for (const constant of Object.keys(protocol.namespace)) {
      assert.ok(page.includes(`${protocol.name}.${constant}`), `${protocol.name}.${constant}`);
    }
  }
});

test('docs for icmp show fields, constants and filter support without colour codes', () => {
  const page = renderDocs('icmp');

  assert.match(page, /type\s+uint8_t\s+Message type/);
  assert.match(page, /icmp\.ECHO_REQUEST\s+8/);
  assert.match(page, /Compiled into the kernel filter: "icmp", fields type, code/);
  assert.ok(!page.includes('\x1b['));
  assert.ok(renderDocs('icmp', { color: true }).includes('\x1b['));
  assert.throws(() => renderDocs('nope'), { code: 'EUNKNOWNPROTOCOL' });
});

test('docs for socket list what the wire offers and what this system lacks', () => {
  const page = renderDocs('socket');

  assert.match(page, /\.inet\(\)\s+AF_INET\s+\d+/);
  assert.match(page, /\.icmp\(\)\s+IPPROTO_ICMP\s+1/);
  assert.match(page, /\.broadcast\(value\)\s+SOL_SOCKET \/ SO_BROADCAST/);
  assert.match(page, /\.timeToLive\(value\)\s+IPPROTO_IP \/ IP_TTL, IPPROTO_IPV6 \/ IPV6_UNICAST_HOPS/);
  assert.ok(page.includes('socket.unsupported'));
  assert.ok(renderDocs().includes('otw docs socket'));
});

test('docs for socket describe the sockets of the wire the interface gives', () => {
  const page = renderDocs('socket', { iface: 'hci0' });

  assert.match(page, /Sockets of the Bluetooth adapter hci0/);
  assert.match(page, /describe\s+wire\.socket\(\)\.raw\(\)\.hci\(\)/);
  assert.match(page, /\.l2cap\(\)\s+BTPROTO_L2CAP/);
  assert.match(page, /\.filter\(value\)\s+SOL_HCI \/ HCI_FILTER/);
  assert.match(page, /\.bind\(address\)\s+local \{ adapter, channel \} for hci/);
  assert.ok(!page.includes('.inet()'));
});

test('otw docs and otw --version work as a command', () => {
  const docs = run('docs', 'dns');

  assert.equal(docs.status, 0);
  assert.match(docs.stdout, /dns\.TYPE_A\s+1/);

  assert.equal(run('--version').stdout.trim(), packageVersion());
  assert.equal(run('docs', 'nope').status, 1);
  assert.equal(run('--nope').status, 1);
});

test('ifconfig lists interfaces and selects one by name in the package and CLI', () => {
  const interfaces = ifconfig();
  const loopback = interfaces.find(iface => iface.internal);

  assert.ok(loopback);
  assert.ok(interfaces.every(iface => Array.isArray(iface.addresses)));
  assert.equal(typeof loopback.up, 'boolean');
  assert.equal(typeof loopback.running, 'boolean');
  assert.ok(loopback.mtu === null || loopback.mtu > 0);
  assert.ok(loopback.addresses.some(({ address }) => address === '127.0.0.1' || address === '::1'));
  assert.deepEqual(ifconfig(loopback.name), loopback);

  const listing = run('ifconfig');
  assert.equal(listing.status, 0, listing.stderr);
  assert.ok(listing.stdout.includes(`${loopback.name}: <`));

  const named = run('ifconfig', loopback.name);
  assert.equal(named.status, 0, named.stderr);
  assert.equal(named.stdout.trimEnd(), renderInterfaces(loopback));

  const all = run('ifconfig', '--json');
  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(JSON.parse(all.stdout).find(iface => iface.name === loopback.name), loopback);

  for (const args of [[loopback.name, '--json'], ['--json', loopback.name]]) {
    const one = run('ifconfig', ...args);
    assert.equal(one.status, 0, one.stderr);
    assert.deepEqual(JSON.parse(one.stdout), loopback);
  }
});

test('.ifconfig lists interfaces, selects one and keeps the REPL open after errors', () => {
  const loopback = ifconfig().find(iface => iface.internal);
  const input = [
    '.ifconfig',
    '.ifconfig otw-no-such-interface',
    '.ifconfig --json',
    `.ifconfig ${loopback.name}`,
    '.exit',
  ].join('\n');

  const shell = spawnSync(process.execPath, [command, '-i', loopback.name], {
    encoding: 'utf8',
    input: `${input}\n`,
  });

  assert.equal(shell.status, 0, shell.stderr);
  assert.equal(shell.stdout.split(renderInterfaces(loopback)).length - 1, 2);
  assert.match(shell.stdout, /Unknown interface: otw-no-such-interface/);
  assert.match(shell.stdout, /Unknown interface: --json/);
});

test('ifconfig shows link status, addresses and interfaces without an address', () => {
  const interfaces = [{
    name: 'en0', up: true, running: true, mtu: 1500, mac: '02:00:00:00:00:01',
    addresses: [
      { family: 'IPv4', address: '192.0.2.1', netmask: '255.255.255.0' },
      { family: 'IPv6', address: 'fe80::1', cidr: 'fe80::1/64', scopeid: 3 },
    ],
  }, {
    name: 'Ethernet 2', up: false, running: false, mtu: null, mac: null, addresses: [],
  }];
  const plain = [
    'en0: <UP,RUNNING>  mtu 1500',
    '    ether  02:00:00:00:00:01',
    '    inet   192.0.2.1  netmask 255.255.255.0',
    '    inet6  fe80::1/64  scopeid 3',
    '',
    'Ethernet 2: <DOWN>',
  ].join('\n');
  assert.equal(renderInterfaces(interfaces), plain);
});

test('ifconfig and ports highlight JSON string and number values in terminals', () => {
  const data = [{ name: 'en0 "2"', address: '192.0.2.1', port: 443, pid: null, up: true, scopeid: 0 }];
  const plain = JSON.stringify(data, null, 2);
  const paint = paintWith(true);

  assert.equal(renderJson(data), plain);
  const expected = plain
    .replace(JSON.stringify(data[0].name), paint.green(JSON.stringify(data[0].name)))
    .replace('"192.0.2.1"', paint.green('"192.0.2.1"'))
    .replace('443', paint.yellow('443'))
    .replace('"scopeid": 0', '"scopeid": ' + paint.yellow('0'));
  assert.equal(renderJson(data, { color: true }), expected);
});

test('ifconfig reports an unknown interface without writing to stdout', () => {
  const name = 'otw-no-such-interface';
  assert.equal(ifconfig(name), undefined);

  const missing = run('ifconfig', name);
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /Unknown interface: otw-no-such-interface/);
});

test('ifconfig and ports reject unexpected arguments', async () => {
  await assert.rejects(main(['ifconfig', '-a']), { code: 'EUSAGE' });
  await assert.rejects(main(['ifconfig', 'en0', 'en1']), { code: 'EUSAGE' });
  await assert.rejects(main(['ports', '--json', 'extra']), { code: 'EUSAGE' });
});

test('otw ports lists the listeners of this machine', () => {
  const listing = run('ports');

  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /^(PROTO\s+ADDRESS\s+PORT\s+PID\s+PROCESS|No open ports found\.)/);

  const json = run('ports', '--json');
  assert.equal(json.status, 0, json.stderr);
  const ports = JSON.parse(json.stdout);
  assert.ok(Array.isArray(ports));
  for (const port of ports) {
    assert.ok(['tcp', 'udp'].includes(port.protocol));
    assert.ok(Number.isInteger(port.port));
    assert.ok('pid' in port && 'process' in port);
  }
});

test('a script run through otw gets wire, the constants, its own arguments and the package', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otw-cli-'));
  const script = path.join(directory, 'script.mjs');

  fs.writeFileSync(script, `
    import otw, { icmp as imported } from 'over-the-wire';
    import { discovery } from 'over-the-wire/scripts';
    console.log(JSON.stringify({
      readyMade: typeof discovery === 'function' && typeof Scripts.discovery === 'function',
      args: process.argv.slice(2),
      iface: wire.iface,
      inherited: otw().iface,
      sameNamespace: imported === icmp,
      built: wire.p.ipv4({ src: '10.0.0.1', dst: '10.0.0.2' }).icmp({ type: icmp.ECHO_REQUEST }).buffer.length,
    }));
  `);

  const result = run('-i', 'lo0', '-f', script, 'first', '--second');

  fs.rmSync(directory, { recursive: true });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    readyMade: true,
    args: ['first', '--second'],
    iface: 'lo0',
    inherited: 'lo0',
    sameNamespace: true,
    built: 36,
  });
});

test('-f takes only files and -s only ready-made scripts', () => {
  const noFile = run('-f', 'discovery');
  const noScript = run('-s', 'nothingLikeThis');

  assert.equal(noFile.status, 1);
  assert.equal(noFile.stderr.trim(), 'otw: No such file: discovery');
  assert.equal(noScript.status, 1);
  assert.equal(noScript.stderr.trim(), 'otw: No such script: nothingLikeThis');
});

test('a script is a command: every event is printed, done is the summary, and its failure is the failure of otw', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otw-cli-'));
  const script = path.join(directory, 'count.mjs');
  const generator = path.join(directory, 'countByYield.mjs');

  fs.writeFileSync(script, `
    export const options = {
      protocols: ['ipv4'],
      args: {
        upTo: { default: 2 },
        fail: { default: false },
        failAtOnce: { default: false },
      },
    };

    export function setup(wire, { failAtOnce }) {
      if (failAtOnce) {
        throw new Error('could not even start');
      }

      this.iface = wire.iface;
    }

    export default async function count(wire, { upTo, fail }) {
      for (let number = 1; number <= upTo; number++) {
        this.emit('number', { number });
      }

      if (fail) {
        throw new Error('counted too far');
      }

      this.emit('done', { counted: upTo, iface: this.iface });
    }

    export function teardown() {
      console.log('torn down');
    }
  `);

  fs.writeFileSync(generator, `
    export const options = {
      args: {
        from: { required: true },
        upTo: { required: true },
        step: { default: 1 },
        label: {},
      },
    };

    export default async function* count(wire, { from, upTo, step }) {
      for (let number = from; number <= upTo; number += step) {
        yield { event: 'number', number };
      }

      this.emit('done', { counted: upTo });
    }
  `);

  const counted = run('-i', 'lo0', '-f', script, '--', '--upTo', '3');
  const yielded = run('-i', 'lo0', '-f', generator, '1', '--upTo', '2');
  const lacking = run('-i', 'lo0', '-f', generator, '1');
  const failed = run('-i', 'lo0', '-f', script, '--', '--fail');
  const failedAtOnce = run('-i', 'lo0', '-f', script, '--', '--failAtOnce');

  fs.rmSync(directory, { recursive: true });

  assert.equal(counted.status, 0, counted.stderr);
  assert.deepEqual(counted.stdout.trim().split('\n'), [
    'torn down',
    'number { number: 1 }',
    'number { number: 2 }',
    'number { number: 3 }',
    "{ counted: 3, iface: 'lo0' }",
  ]);

  assert.equal(yielded.status, 0, yielded.stderr);
  assert.deepEqual(yielded.stdout.trim().split('\n'), [
    'number { number: 1 }',
    'number { number: 2 }',
    '{ counted: 2 }',
  ]);

  assert.equal(lacking.status, 1);
  assert.equal(lacking.stdout, '');
  assert.equal(lacking.stderr.trim(), `Usage: otw -f ${generator} <from> <upTo> [--step 1] [--label ...]`);

  assert.notEqual(failed.status, 0);
  assert.match(failed.stdout, /number { number: 2 }/);
  assert.match(failed.stderr, /counted too far/);
  assert.notEqual(failedAtOnce.status, 0);
  assert.match(failedAtOnce.stdout, /torn down/);
  assert.match(failedAtOnce.stderr, /could not even start/);
});

const waitingScript = (log) => {
  return {
    setup() {
      this.waiting = new Promise((resolve) => {
        this.release = resolve;
      });
    },
    default: async function waiting() {
      this.emit('started', { at: 1 });
      await this.waiting;
      log.push(`stopped: ${this.signal.aborted}`);
      this.emit('done', { waited: true });
    },
    teardown(wire) {
      log.push(`torn down, wire has ${wire.captures.size} capture`);
      this.release();
    },
  };
};

test('a run keeps what was emitted before anybody listened, both styles look the same from outside, and stop tears down once', async () => {
  const wire = { captures: new Set() };
  const heard = [];

  const streamed = runScriptModule({
    default: async function numbers() {
      this.emit('number', { number: 1 });
      this.emit('done', { counted: 1 });
    },
  }, wire);

  const yielded = runScriptModule({
    default: async function* numbers() {
      yield { event: 'number', number: 1 };
      yield { event: 'done', counted: 1 };
    },
  }, wire);

  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });

  streamed.on('number', (item) => {
    heard.push(item);
  });

  streamed.on('done', (item) => {
    heard.push(item);
  });

  await once(streamed, 'end');

  const iterated = [];

  for await (const item of yielded) {
    iterated.push(item);
  }

  assert.deepEqual(heard, [{ event: 'number', number: 1 }, { event: 'done', counted: 1 }]);
  assert.deepEqual(iterated, heard);
  assert.equal(inspect(streamed), '<Run numbers | ended>');

  const log = [];
  const stopped = runScriptModule(waitingScript(log), wire);

  assert.ok(activeRuns.has(stopped));

  stopped.on('started', () => {
    stopped.stop();
  });

  await once(stopped, 'end');
  await stopped.stop();

  assert.deepEqual(log, ['torn down, wire has 0 capture', 'stopped: true']);
  assert.equal(inspect(stopped), '<Run waiting | stopped>');
  assert.equal(activeRuns.has(stopped), false);

  const failing = runScriptModule({
    default: async function failing() {
      this.emit('number', { number: 1 });
      throw new Error('gave up');
    },
  }, wire);

  const beforeTheFailure = [];

  await assert.rejects(async () => {
    for await (const item of failing) {
      beforeTheFailure.push(item);
    }
  }, /gave up/);

  assert.deepEqual(beforeTheFailure, [{ event: 'number', number: 1 }]);
  assert.equal(inspect(failing), '<Run failing | failed>');
});

test('the shell settles what is typed before printing it', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const printed = [];

  output.on('data', (chunk) => {
    printed.push(chunk.toString());
  });

  const { server, finished } = startRepl({ iface: 'lo0', version: '0.0.0', input, output });

  input.write('icmp.ECHO_REQUEST\n');
  input.write('Promise.resolve({ then: undefined, settled: dns.PORT })\n');
  input.write('wire.iface\n');
  input.write('.exit\n');

  await finished;

  const text = printed.join('');

  assert.ok(text.includes('8'));
  assert.ok(text.includes('settled: 53'));
  assert.ok(text.includes("'lo0'"));
  assert.equal(typeof server.commands.docs.action, 'function');
  assert.equal(typeof server.commands.ifconfig.action, 'function');
  assert.equal(typeof server.commands.ports.action, 'function');

  Wire.defaults.iface = null;

  for (const name of ['wire', 'otw', 'docs', 'ports', 'glob', 'pcap', 'icmp', 'dns', 'tcp', 'udp']) {
    delete globalThis[name];
  }
});

test('.reset stops every capture and script the shell has started, and the wire can be used again', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const { session, finished } = startRepl({ iface: 'lo0', version: '0.0.0', input, output });

  output.resume();

  session.wire.system.openDevice = () => {
    return new PassThrough({ objectMode: true });
  };

  const capture = await session.wire.capture();
  const tornDown = [];
  const waiting = runScriptModule(waitingScript(tornDown), session.wire);

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  assert.equal(session.wire.captures.size, 1);
  assert.ok(activeRuns.has(waiting));

  const log = console.log;
  const logged = [];

  console.log = (line) => {
    logged.push(line);
  };

  input.write('.reset\n');

  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });

  console.log = log;

  assert.deepEqual(logged, ['Stopped 1 capture, 0 sockets, 1 script']);
  assert.equal(capture.destroyed, true);
  assert.deepEqual(tornDown, ['torn down, wire has 1 capture', 'stopped: true']);
  assert.equal(session.wire.captures.size, 0);
  assert.equal(activeRuns.has(waiting), false);

  const again = await session.wire.capture();

  assert.equal(again.destroyed, false);

  input.write('.exit\n');
  await finished;

  assert.equal(again.destroyed, true);

  Wire.defaults.iface = null;

  for (const name of ['wire', 'otw', 'docs', 'ports', 'glob', 'pcap', 'icmp', 'dns', 'tcp', 'udp', 'Scripts']) {
    delete globalThis[name];
  }
});

test('the banner carries the version, and the interface when one is bound', () => {
  assert.ok(banner({ version: '1.2.3', iface: null }).includes('over-the-wire 1.2.3'));
  assert.ok(banner({ version: '1.2.3', iface: 'en0' }).includes('on en0'));
  assert.ok(!banner({ version: '1.2.3', iface: null }).includes('on '));
});

test('otw topology draws a capture file, and says what it needs without one', async () => {
  const output = new PassThrough();
  const written = [];

  output.columns = 100;
  output.on('data', (chunk) => {
    written.push(chunk.toString());
  });

  await drawTopology({ file: 'misc/traceroute/traceroute.pcapng', output });

  assert.ok(written.join('').startsWith('Network\n'));
  assert.ok(written.join('').includes('192.168.1.1  router  70:0b:01:41:6b:45'));

  await assert.rejects(main(['topology']), { code: 'EUSAGE', message: /needs a capture file/ });
});

test('what is logged while a line is being typed goes above it, and the line comes back', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const printed = [];
  const log = console.log;

  input.isTTY = true;
  input.setRawMode = () => {};
  output.isTTY = true;
  output.columns = 80;
  output.rows = 24;

  output.on('data', (chunk) => {
    printed.push(chunk.toString());
  });

  console.log = (...values) => {
    output.write(`${values.join(' ')}\n`);
  };

  const pause = () => new Promise(resolve => setTimeout(resolve, 30));
  const { server, session, finished } = startRepl({ iface: 'lo0', version: '0.0.0', input, output, prompt: 'otw> ' });

  try {
    await pause();
    printed.length = 0;

    input.write('wire.ifa');
    await pause();
    console.log('a packet arrived');
    await pause();

    const whileTyping = printed.join('');

    assert.match(whileTyping, /^wire\.ifa[\s\S]*\x1b\[1G\x1b\[0Ja packet arrived\n\x1b\[1G\x1b\[0Jotw> wire\.ifa/);
    assert.equal(server.line, 'wire.ifa');

    printed.length = 0;
    input.write('ce; console.log("from the line itself"); 5\n');
    await pause();

    const whileRunning = printed.join('');

    assert.ok(whileRunning.includes('from the line itself\n'));
    assert.equal(whileRunning.split('otw> ').length, 2);
    assert.equal(session.wire.topology.packets, 0);
  }
  finally {
    input.write('.exit\n');
    await finished;
    console.log = log;
    Wire.defaults.iface = null;

    for (const name of ['wire', 'otw', 'docs', 'ports', 'glob', 'pcap', 'icmp', 'dns', 'tcp', 'udp']) {
      delete globalThis[name];
    }
  }
});
