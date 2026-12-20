import yargs from 'yargs';

import { ifconfig } from '#lib/ifconfig';
import { getOpenPorts } from '#lib/ports';
import { renderDocs } from '#lib/cli/docs';
import { renderInterfaces } from '#lib/cli/ifconfig';
import { renderPorts } from '#lib/cli/ports';
import { colorsWanted, renderJson } from '#lib/cli/style';
import { packageVersion, upgrade } from '#lib/cli/host';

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

const printListing = (result, render, json) => {
  const format = json ? renderJson : render;
  console.log(format(result, { color: colorsWanted() }));
};

const printInterfaces = ({ name, json }) => {
  const result = ifconfig(name);
  if (result === undefined) {
    throw usageError(`Unknown interface: ${name}`);
  }
  printListing(result, renderInterfaces, json);
};

const printPorts = async ({ json }) => {
  printListing(await getOpenPorts(), renderPorts, json);
};

const changeMac = async ({ iface, action }) => {
  const { runMac } = await import('#lib/cli/mac');
  console.log(await runMac({ iface, action }));
};

const upgradeItself = async () => {
  await upgrade();
};

const SCRIPTS_ACTIONS = ['update', 'reset'];

const manageScripts = async ({ action }) => {
  const { update, forgetScripts, listedScripts } = await import('#lib/cli/scriptsStore');

  if (action === 'update') {
    await update();
    return;
  }

  if (action === 'reset') {
    forgetScripts();
    return;
  }

  if (action !== undefined) {
    throw usageError(`otw scripts takes ${SCRIPTS_ACTIONS.join(' or ')}, not ${action}`);
  }

  for (const { name, version, origin, protocols } of await listedScripts()) {
    console.log(`${name.padEnd(16)}${String(version).padEnd(6)}${origin.padEnd(10)}${protocols.join(', ')}`);
  }
};

const drawTopology = async ({ file, output = process.stdout }) => {
  if (file === undefined) {
    throw usageError('otw topology needs a capture file: otw topology capture.pcapng');
  }

  const { topology } = await import('#lib/topology/index');
  const seen = await topology.of(file);

  seen.display({ output });
};

const commandLine = (argv, handlers = { openShell, runScript, printDocs, printInterfaces, printPorts, changeMac, upgradeItself, manageScripts, drawTopology }) => {
  return yargs(argv)
    .scriptName('otw')
    .parserConfiguration({ 'halt-at-non-option': true })
    .usage('$0 [options]                    start the interactive shell')
    .usage('$0 [options] -f <file> [args...]   run a script file with wire and the protocol constants as globals')
    .usage('$0 [options] -s <name> [args...]   run a ready-made script by its name: otw -s discovery -- --timeout 5000')
    .usage('$0 docs [protocol]              describe a protocol: fields, constants, filter support')
    .usage('$0 ifconfig [name] [--json]     list all interfaces or show one by name')
    .usage('$0 ports [--json]               list the ports this machine listens on and the processes behind them')
    .usage('$0 topology <capture file>      draw who is on the network recorded in a pcap or pcapng file')
    .usage('$0 mac                          show the MAC address of the interface')
    .usage('$0 mac <address>                change it; "random" for a random one, "restore" to go back (needs root)')
    .usage('$0 scripts                      list the ready-made scripts: name, version, built in or fetched')
    .usage('$0 update                       fetch the latest ready-made scripts, the same as otw scripts update')
    .usage('$0 scripts reset                forget the fetched scripts, back to the built in ones')
    .usage('$0 upgrade                      replace this otw with the latest release')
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

        if (first === 'ifconfig' || first === 'ports') {
          const index = rest.indexOf('--json');
          const json = index !== -1;
          if (json) rest.splice(index, 1);

          if (first === 'ports') {
            if (rest.length) throw usageError('Usage: otw ports [--json]');
            return handlers.printPorts({ json });
          }

          if (rest.length > 1 || rest[0]?.startsWith('-') || iface !== null) {
            throw usageError('Usage: otw ifconfig [name] [--json]');
          }
          return handlers.printInterfaces({ name: rest[0], json });
        }

        if (first === 'topology') {
          return handlers.drawTopology({ file: rest[0] });
        }

        if (first === 'mac') {
          return handlers.changeMac({ iface, action: rest[0] });
        }

        if (first === 'update') {
          return handlers.manageScripts({ action: 'update' });
        }

        if (first === 'scripts') {
          return handlers.manageScripts({ action: rest[0] });
        }

        if (first === 'upgrade') {
          return handlers.upgradeItself();
        }

        throw usageError(`Unknown command: ${first}`);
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
    if (err.code === 'EUSAGE' || err.code === 'EUNKNOWNPROTOCOL' || err.code === 'EUNSUPPORTEDOS' || err.code === 'EUNSUPPORTEDWIRE' || err.code === 'ESCRIPT' || err.code === 'EMAC') {
      console.error(`otw: ${err.message}`);
    }
    else if (err.code === 'EARGUMENT') {
      console.error(err.message);
    }
    else {
      console.error(err);
    }

    process.exitCode = 1;
  }
};

export { main, mainOrExit, commandLine, packageVersion, drawTopology };
