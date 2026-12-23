import os from 'node:os';
import path from 'node:path';
import repl from 'node:repl';
import readline from 'node:readline';

import { stopAll } from '#lib/scripts/runtime';
import { openSession, installGlobals, printDocs, printInterfaces, printPorts } from '#lib/cli/session';
import { banner } from '#lib/cli/logo';
import { upgrade } from '#lib/cli/host';
import { update } from '#lib/cli/scriptsStore';
import { renderScripts } from '#lib/cli/scripts';
import { colorsWanted } from '#lib/cli/style';

const HISTORY_FILE = '.otw_history';

const isThenable = (value) => {
  return value !== null && (typeof value == 'object' || typeof value == 'function') && typeof value.then == 'function';
};

const ASSIGNED_NAME = /^\s*([A-Za-z_$][\w$]*)\s*=(?!=)/;

const keepSettledValue = (command, context, pending, settled) => {
  const [, name] = command.match(ASSIGNED_NAME) ?? [];

  if (name !== undefined && context[name] === pending) {
    context[name] = settled;
  }
};

const CONSOLE_METHODS = ['log', 'info', 'debug', 'warn', 'error', 'dir', 'table', 'trace'];

const printAboveTheLineBeingTyped = (server, target = console) => {
  const original = {};
  const displayPrompt = server.displayPrompt;

  server.prependListener('line', () => {
    server.busyWithALine = true;
  });

  server.displayPrompt = (...options) => {
    if (server.closed) {
      return;
    }

    server.busyWithALine = false;
    displayPrompt.apply(server, options);
  };

  const takeTheLineAway = () => {
    const { rows: rowsAboveTheCursor } = server.getCursorPos();

    readline.moveCursor(server.output, 0, -rowsAboveTheCursor);
    readline.cursorTo(server.output, 0);
    readline.clearScreenDown(server.output);
  };

  for (const method of CONSOLE_METHODS) {
    original[method] = target[method];

    target[method] = (...values) => {
      if (!server.terminal || server.busyWithALine === true || server.closed === true) {
        original[method].apply(target, values);
        return;
      }

      takeTheLineAway();
      original[method].apply(target, values);
      server.prompt(true);
    };
  }

  server.once('exit', () => {
    for (const method of CONSOLE_METHODS) {
      target[method] = original[method];
    }
  });
};

const settleBeforePrinting = (server) => {
  const evaluate = server.eval;
  const deliverLine = server.listeners('line');
  const waitingLines = [];
  let settling = false;

  const deliverWaitingLines = () => {
    while (!settling && waitingLines.length > 0) {
      const line = waitingLines.shift();

      for (const deliver of deliverLine) {
        deliver.call(server, line);
      }
    }
  };

  server.removeAllListeners('line');

  server.on('line', (line) => {
    waitingLines.push(line);
    deliverWaitingLines();
  });

  server.eval = (command, context, file, finish) => {
    evaluate.call(server, command, context, file, (err, result) => {
      if (err || !isThenable(result)) {
        finish(err, result);
        return;
      }

      settling = true;

      const settle = (failure, settled) => {
        settling = false;
        finish(failure, settled);
        deliverWaitingLines();
      };

      Promise.resolve(result).then(
        (settled) => {
          keepSettledValue(command, server.context, result, settled);
          settle(null, settled);
        },
        (failure) => {
          settle(failure);
        },
      );
    });
  };
};

const DEFAULT_PROMPT = 'otw> ';

const counted = (count, noun) => {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
};

const promptFor = async (wire) => {
  try {
    const iface = await wire.defaultInterface();
    const { ipv4, ipv6 } = wire.addresses(iface);
    const address = ipv4 ?? ipv6;

    return address === undefined ? `otw(${iface})> ` : `otw(${iface}):${address}> `;
  }
  catch (err) {
    return DEFAULT_PROMPT;
  }
};

const startRepl = ({ iface = null, version, input = process.stdin, output = process.stdout, prompt = DEFAULT_PROMPT } = {}) => {
  const session = openSession({ iface });

  if (output.isTTY) {
    output.write(`${banner({ version, iface, color: colorsWanted(output) })}\n\n`);
  }

  const server = repl.start({
    prompt,
    input,
    output,
    useGlobal: true,
    ignoreUndefined: true,
  });

  server.writer.options.showProxy = false;

  installGlobals(session.globals, server.context);
  printAboveTheLineBeingTyped(server);
  settleBeforePrinting(server);

  server.defineCommand('docs', {
    help: 'Fields and constants of a protocol, for example .docs icmp',
    action(name) {
      try {
        printDocs(name.trim().length > 0 ? name.trim() : undefined);
      }
      catch (err) {
        console.log(err.message);
      }

      this.displayPrompt();
    },
  });

  server.defineCommand('reset', {
    help: 'Stop every capture, socket and script this shell has started; variables are kept',
    action() {
      stopAll().then((scripts) => {
        const captures = session.wire.captures.size;
        const sockets = session.wire.openSockets.size;

        session.wire.close();
        console.log(`Stopped ${counted(captures, 'capture')}, ${counted(sockets, 'socket')}, ${counted(scripts, 'script')}`);
        this.displayPrompt();
      });
    },
  });

  server.defineCommand('ifconfig', {
    help: 'List interfaces or show one with .ifconfig <name>',
    action(name) {
      try {
        printInterfaces(name.trim() || undefined);
      }
      catch (err) {
        console.log(err.message);
      }

      this.displayPrompt();
    },
  });

  server.defineCommand('ports', {
    help: 'Ports this machine listens on and the processes behind them',
    action() {
      printPorts().catch((err) => {
        console.log(err.message);
      }).finally(() => {
        this.displayPrompt();
      });
    },
  });

  const scriptsReady = session.loadFetchedScripts().catch((err) => {
    console.log(err.message);
  });

  server.defineCommand('scripts', {
    help: 'List scripts or show arguments and events with .scripts <name>',
    async action(name) {
      try {
        await scriptsReady;
        const help = renderScripts(session.globals.Scripts, name.trim(), { color: colorsWanted(output), repl: true });
        output.write(`${help}\n`);
      }
      catch (err) {
        output.write(`${err.message}\n`);
      }
      finally {
        this.displayPrompt();
      }
    },
  });

  server.defineCommand('update', {
    help: 'Fetch the latest ready-made scripts; the binary stays as it is',
    action() {
      update().then(() => session.loadFetchedScripts()).catch((err) => {
        console.log(err.message);
      }).finally(() => {
        this.displayPrompt();
      });
    },
  });

  server.defineCommand('upgrade', {
    help: 'Replace this otw with the latest release',
    action() {
      upgrade().catch((err) => {
        console.log(err.message);
      }).finally(() => {
        this.displayPrompt();
      });
    },
  });

  if (input.isTTY) {
    server.setupHistory(path.join(os.homedir(), HISTORY_FILE), () => {});
  }

  const finished = new Promise((resolve) => {
    server.once('exit', () => {
      stopAll().then(() => {
        session.wire.close();
        resolve();
      });
    });
  });

  return { server, session, finished, scriptsReady };
};

export { startRepl, settleBeforePrinting, printAboveTheLineBeingTyped, isThenable, promptFor, keepSettledValue };
