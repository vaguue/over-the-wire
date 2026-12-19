import otw, { Wire, Packet, pcap, system, glob } from '#lib/index';
import * as builtInScripts from '#lib/scripts/index';
import { fetchedScripts } from '#lib/cli/scriptsStore';
import { namespaces } from '#lib/protocols';
import { renderDocs } from '#lib/cli/docs';
import { renderPorts } from '#lib/cli/ports';
import { colorsWanted } from '#lib/cli/style';

const printDocs = (name) => {
  console.log(renderDocs(name, { color: colorsWanted() }));
};

const printPorts = async (options) => {
  console.log(renderPorts(await system.getOpenPorts(options), { color: colorsWanted() }));
};

const openSession = ({ iface = null } = {}) => {
  Wire.defaults.iface = iface;

  const wire = otw({ topology: true });
  const Scripts = {};

  const offer = (scripts) => {
    for (const name of Object.keys(Scripts)) {
      delete Scripts[name];
    }

    for (const [name, value] of Object.entries({ ...builtInScripts, ...scripts })) {
      if (value?.startsAScript !== true || builtInScripts.isAvailable(value, wire)) {
        Scripts[name] = value;
      }
    }
  };

  const loadFetchedScripts = async () => {
    const { version, scripts } = await fetchedScripts();

    offer(scripts);
    return version;
  };

  offer({});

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

export { openSession, installGlobals, printDocs, printPorts };
