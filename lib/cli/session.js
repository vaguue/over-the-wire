import otw, { Wire, Packet, pcap, system, glob } from '#lib/index';
import { catalogue } from '#lib/scripts/catalogue';
import { run } from '#lib/scripts/runtime';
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

const runnable = (scripts) => {
  const offered = {};

  for (const [name, script] of Object.entries(scripts)) {
    offered[name] = (wire, args) => {
      return run(script, wire, args);
    };
  }

  return offered;
};

const openSession = ({ iface = null } = {}) => {
  Wire.defaults.iface = iface;

  const wire = otw({ topology: true });

  return {
    wire,
    globals: {
      wire,
      otw,
      Packet,
      pcap,
      system,
      glob,
      Scripts: runnable(catalogue),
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

export { openSession, runnable, installGlobals, printDocs, printPorts };
