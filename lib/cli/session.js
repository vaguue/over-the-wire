import otw, { Wire, Packet, pcap, system, glob } from '#lib/index';
import { catalogue } from '#lib/scripts/catalogue';
import { run } from '#lib/scripts/runtime';
import { isAvailable } from '#lib/scripts/support';
import { listedScripts } from '#lib/cli/scriptsStore';
import { namespaces } from '#lib/protocols';
import { renderDocs } from '#lib/cli/docs';
import { renderInterfaces } from '#lib/cli/ifconfig';
import { renderPorts } from '#lib/cli/ports';
import { colorsWanted } from '#lib/cli/style';

const printDocs = (name) => {
  console.log(renderDocs(name, { color: colorsWanted() }));
};

const printInterfaces = (name) => {
  const interfaces = otw.ifconfig(name);
  if (interfaces === undefined) {
    throw new Error(`Unknown interface: ${name}`);
  }

  console.log(renderInterfaces(interfaces));
};

const printPorts = async (options) => {
  console.log(renderPorts(await system.getOpenPorts(options)));
};

const openSession = ({ iface = null } = {}) => {
  Wire.defaults.iface = iface;

  const wire = otw({ topology: true });
  const Scripts = {};

  const offer = (scripts) => {
    for (const name of Object.keys(Scripts)) {
      delete Scripts[name];
    }

    for (const [name, script] of Object.entries(scripts)) {
      if (isAvailable(script.options, wire)) {
        Scripts[name] = (ownWire, args) => {
          return run(script, ownWire, args);
        };
        Scripts[name].options = script.options;
      }
    }
  };

  const loadFetchedScripts = async () => {
    const offered = await listedScripts();

    offer(offered);
    return offered;
  };

  offer(catalogue);

  return {
    wire,
    loadFetchedScripts,
    globals: {
      wire,
      otw,
      Packet,
      pcap,
      system,
      glob,
      Scripts,
      docs: printDocs,
      ports: printPorts,
      ...namespaces(),
    },
  };
};

const installGlobals = (globals, target = globalThis) => {
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(target, name, {
      value,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
};

export { openSession, installGlobals, printDocs, printInterfaces, printPorts };
