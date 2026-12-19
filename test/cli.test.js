import { strict as assert } from 'node:assert';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { Wire, protocols } from '#lib/index';
import { main, packageVersion, drawTopology } from '#lib/cli/main';
import { renderDocs } from '#lib/cli/docs';
import { startRepl } from '#lib/cli/repl';
import { banner } from '#lib/cli/logo';
import { Script, running as runningScripts } from 'over-the-wire/scripts';

const command = fileURLToPath(import.meta.resolve('over-the-wire/package.json')).replace('package.json', path.join('bin', 'otw.js'));

const run = (...args) => {
  return spawnSync(process.execPath, [command, ...args], { encoding: 'utf8' });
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

test('arguments before the first positional belong to otw, the rest to the script', async () => {
  const handlers = recordingHandlers();

  await main(['-i', 'en0', 'script.js', '8.8.8.8', '-i', 'x', '--help', '--count=4'], handlers);
  await main(['--iface=eth0'], handlers);
  await main([], handlers);
  await main(['docs', 'icmp'], handlers);
  await main(['docs'], handlers);
  await main(['ports'], handlers);
  await main(['-i', 'hci0', 'docs', 'socket'], handlers);
  await main(['topology', 'capture.pcapng'], handlers);

  assert.deepEqual(handlers.calls, [
    ['script', { iface: 'en0', file: 'script.js', scriptArguments: ['8.8.8.8', '-i', 'x', '--help', '--count=4'] }],
    ['shell', { iface: 'eth0' }],
    ['shell', { iface: null }],
    ['docs', { protocol: 'icmp', iface: null }],
    ['docs', { protocol: undefined, iface: null }],
    ['ports'],
    ['docs', { protocol: 'socket', iface: 'hci0' }],
    ['topology', { file: 'capture.pcapng' }],
  ]);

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

test('otw ports lists the listeners of this machine', () => {
  const listing = run('ports');

  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /^(PROTO\s+ADDRESS\s+PORT\s+PID\s+PROCESS|No open ports found\.)/);
});

test('a script run through otw gets wire, the constants, its own arguments and the package', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otw-cli-'));
  const script = path.join(directory, 'script.mjs');

  fs.writeFileSync(script, `
    import otw, { icmp as imported } from 'over-the-wire';
    import { discovery } from 'over-the-wire/scripts';
    console.log(JSON.stringify({
      readyMade: discovery === Scripts.discovery,
      args: process.argv.slice(2),
      iface: wire.iface,
      inherited: otw().iface,
      sameNamespace: imported === icmp,
      built: wire.p.ipv4({ src: '10.0.0.1', dst: '10.0.0.2' }).icmp({ type: icmp.ECHO_REQUEST }).buffer.length,
    }));
  `);

  const result = run('-i', 'lo0', script, 'first', '--second');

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

test('a script that returns an emitter is a command: what it reports is printed, and its failure is the failure of otw', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otw-cli-'));
  const script = path.join(directory, 'count.mjs');

  fs.writeFileSync(script, `
    import { Script } from 'over-the-wire/scripts';

    export const options = { protocols: ['ipv4'] };

    export default async function count(wire, { upTo = 2, fail = false, failAtOnce = false } = {}) {
      const running = new Script('count');

      if (failAtOnce) {
        Promise.reject(new Error('could not even start')).catch((err) => {
          running.destroy(err);
        });

        return running;
      }

      setImmediate(() => {
        for (let number = 1; number <= upTo; number++) {
          running.report('number', { number });
        }

        if (fail) {
          running.destroy(new Error('counted too far'));
          return;
        }

        running.end({ counted: upTo, iface: wire.iface });
      });

      return running;
    }
  `);

  const counted = run('-i', 'lo0', script, '--upTo', '3');
  const failed = run('-i', 'lo0', script, '--fail');
  const failedAtOnce = run('-i', 'lo0', script, '--failAtOnce');

  fs.rmSync(directory, { recursive: true });

  assert.equal(counted.status, 0, counted.stderr);
  assert.deepEqual(counted.stdout.trim().split('\n'), [
    'number { number: 1 }',
    'number { number: 2 }',
    'number { number: 3 }',
    "{ counted: 3, iface: 'lo0' }",
  ]);

  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /counted too far/);
  assert.notEqual(failedAtOnce.status, 0);
  assert.match(failedAtOnce.stderr, /could not even start/);
  assert.doesNotMatch(failedAtOnce.stderr, /Emitted 'error' event/);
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

  let tornDown = false;

  const capture = await session.wire.capture();
  const waiting = new Script('waiting');

  waiting.onDestroy(() => {
    tornDown = true;
  });

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  assert.equal(session.wire.captures.size, 1);
  assert.ok(runningScripts.has(waiting));

  const log = console.log;
  const logged = [];

  console.log = (line) => {
    logged.push(line);
  };

  input.write('.reset\n');

  await new Promise((resolve) => {
    setImmediate(resolve);
  });

  console.log = log;

  assert.deepEqual(logged, ['Stopped 1 capture, 0 sockets, 1 script']);
  assert.equal(capture.destroyed, true);
  assert.equal(tornDown, true);
  assert.equal(waiting.destroyed, true);
  assert.equal(session.wire.captures.size, 0);
  assert.equal(runningScripts.has(waiting), false);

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
