import yargs from 'yargs';

import { renderDocs } from '#lib/cli/docs';
import { colorsWanted } from '#lib/cli/style';
import { packageVersion, update } from '#lib/cli/host';

const usageError = (message) => {
  const err = new Error(message);
  err.code = 'EUSAGE';
  return err;
};

const openShell = async ({ iface }) => {
  const { startRepl, promptFor } = await import('#lib/cli/repl');
  const { otw } = await import('#lib/wire');
  const prompt = await promptFor(otw({ iface }));

  await startRepl({ iface, version: packageVersion(), prompt }).finished;
};

const runScript = async ({ iface, file, readyMade = false, scriptArguments }) => {
  const { runFile } = await import('#lib/cli/run');
  await runFile(file, { iface, readyMade, scriptArguments });
};

const printDocs = ({ protocol, iface = null }) => {
  console.log(renderDocs(protocol, { color: colorsWanted(), iface }));
};

const printPorts = async () => {
  const { printPorts: print } = await import('#lib/cli/session');
  await print();
};

const changeMac = async ({ iface, action }) => {
  const { runMac } = await import('#lib/cli/mac');
  console.log(await runMac({ iface, action }));
};

const updateItself = async () => {
  await update();
};

const drawTopology = async ({ file, output = process.stdout }) => {
  if (file === undefined) {
    throw usageError('otw topology needs a capture file: otw topology capture.pcapng');
  }

  const { topology } = await import('#lib/topology/index');
  const seen = await topology.of(file);

  seen.display({ output });
};

const commandLine = (argv, handlers = { openShell, runScript, printDocs, printPorts, changeMac, updateItself, drawTopology }) => {
  return yargs(argv)
    .scriptName('otw')
    .parserConfiguration({ 'halt-at-non-option': true })
    .usage('$0 [options]                    start the interactive shell')
    .usage('$0 [options] -f <file> [args...]   run a script file with wire and the protocol constants as globals')
    .usage('$0 [options] -s <name> [args...]   run a ready-made script by its name: otw -s discovery -- --timeout 5000')
    .usage('$0 docs [protocol]              describe a protocol: fields, constants, filter support')
    .usage('$0 ports                        list the ports this machine listens on and the processes behind them')
    .usage('$0 topology <capture file>      draw who is on the network recorded in a pcap or pcapng file')
    .usage('$0 mac                          show the MAC address of the interface')
    .usage('$0 mac <address>                change it; "random" for a random one, "restore" to go back (needs root)')
    .usage('$0 update                       replace this otw with the latest release')
    .option('iface', {
      alias: 'i',
      type: 'string',
      requiresArg: true,
      describe: 'interface to use, otherwise chosen by the routing table',
    })
    .option('file', {
      alias: 'f',
      type: 'string',
      requiresArg: true,
      describe: 'script file to run',
    })
    .option('script', {
      alias: 's',
      type: 'string',
      requiresArg: true,
      conflicts: 'file',
      describe: 'ready-made script to run, by its name',
    })
    .version(packageVersion())
    .alias('version', 'v')
    .help()
    .alias('help', 'h')
    .strictOptions()
    .exitProcess(false)
    .wrap(null)
    .fail((message, err) => {
      if (err === undefined || err === null || err.name === 'YError') {
        throw usageError(message ?? err.message);
      }

      throw err;
    })
    .command({
      command: '$0',
      describe: false,
      handler: ({ iface = null, file, script, _: positionals }) => {
        const [first, ...rest] = positionals.map(String);

        if (file !== undefined) {
          return handlers.runScript({ iface, file, readyMade: false, scriptArguments: positionals.map(String) });
        }

        if (script !== undefined) {
          return handlers.runScript({ iface, file: script, readyMade: true, scriptArguments: positionals.map(String) });
        }

        if (first === undefined) {
          return handlers.openShell({ iface });
        }

        if (first === 'docs') {
          return handlers.printDocs({ protocol: rest[0], iface });
        }

        if (first === 'ports') {
          return handlers.printPorts();
        }

        if (first === 'topology') {
          return handlers.drawTopology({ file: rest[0] });
        }

        if (first === 'mac') {
          return handlers.changeMac({ iface, action: rest[0] });
        }

        if (first === 'update') {
          return handlers.updateItself();
        }

        throw usageError(`${first} is not a command of otw. A script file runs with otw -f ${first}, a ready-made script with otw -s ${first}`);
      },
    });
};

const main = async (argv = process.argv.slice(2), handlers) => {
  await commandLine(argv, handlers).parseAsync();
};

const mainOrExit = async (argv) => {
  try {
    await main(argv);
  }
  catch (err) {
    if (err.code === 'EUSAGE' || err.code === 'EUNKNOWNPROTOCOL' || err.code === 'EUNSUPPORTEDOS' || err.code === 'ESCRIPT' || err.code === 'EMAC') {
      console.error(`otw: ${err.message}`);
    }
    else {
      console.error(err);
    }

    process.exitCode = 1;
  }
};

export { main, mainOrExit, commandLine, packageVersion, drawTopology };
