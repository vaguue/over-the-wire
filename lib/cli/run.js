import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { openSession, installGlobals } from '#lib/cli/session';
import { exposePackage, importScript } from '#lib/cli/host';
import { runsOn, unsupportedReason } from '#lib/scripts/support';
import { run } from '#lib/scripts/runtime';
import { givenArguments } from '#lib/scripts/arguments';
import { parseScriptArguments, withoutSeparator } from '#lib/cli/scriptArguments';

const resolvePackageToThisInstall = () => {
  return exposePackage();
};

const unsupportedSystem = (file, supported, platform) => {
  const err = new Error(`${path.basename(file)} supports ${supported.join(', ')}, this system is ${platform}`);
  err.code = 'EUNSUPPORTEDOS';
  return err;
};

const checkSupportedSystem = (file, options, platform) => {
  const supported = options?.supported_os;

  if (!Array.isArray(supported)) {
    return;
  }

  if (!runsOn(supported, platform)) {
    throw unsupportedSystem(file, supported, platform);
  }
};

const defaultExportIsNotAFunction = (file, exported) => {
  const err = new Error(`${path.basename(file)} exports ${typeof exported} by default: a script exports the function to run, export default async function name(wire, args) { ... }`);
  err.code = 'ESCRIPT';
  return err;
};

const SUMMARY = 'done';

const printedUntilOver = async (running, log) => {
  const interrupted = () => {
    running.stop().catch(() => {});
  };

  process.once('SIGINT', interrupted);

  try {
    for await (const { event, ...values } of running) {
      if (event === SUMMARY) {
        log(values);
      }
      else {
        log(event, values);
      }
    }
  }
  finally {
    process.removeListener('SIGINT', interrupted);
  }
};

const checkWire = (file, options, wire) => {
  const reason = unsupportedReason(path.basename(file), { protocols: options?.protocols }, wire);

  if (reason !== null) {
    const err = new Error(reason);
    err.code = 'EUNSUPPORTEDWIRE';
    throw err;
  }
};

const scriptError = (message) => {
  const err = new Error(message);
  err.code = 'ESCRIPT';
  return err;
};

const loadedScript = (file, scriptPath, readyMade, catalogue) => {
  if (readyMade && Object.hasOwn(catalogue, file)) {
    return catalogue[file];
  }

  if (readyMade) {
    throw scriptError(`No such script: ${file}`);
  }

  if (!fs.existsSync(scriptPath)) {
    throw scriptError(`No such file: ${file}`);
  }

  return importScript(pathToFileURL(scriptPath).href);
};

const givenOrUsage = (script, args, file, readyMade) => {
  try {
    return givenArguments(script, args);
  }
  catch (err) {
    if (err.code !== 'EARGUMENT') {
      throw err;
    }

    const usage = new Error(`Usage: otw ${readyMade ? '-s' : '-f'} ${file} ${err.usage}`);
    usage.code = 'EARGUMENT';
    throw usage;
  }
};

const runFile = async (file, { iface = null, readyMade = false, scriptArguments = [], platform = os.platform(), log = console.log } = {}) => {
  const session = openSession({ iface });
  const scriptPath = path.resolve(file);
  const ownArguments = withoutSeparator(scriptArguments);

  installGlobals(session.globals);
  resolvePackageToThisInstall();

  process.argv = [process.argv[0], scriptPath, ...ownArguments];

  const script = await loadedScript(file, scriptPath, readyMade, await session.loadFetchedScripts());

  if (script.default === undefined) {
    return session;
  }

  if (typeof script.default != 'function') {
    throw defaultExportIsNotAFunction(file, script.default);
  }

  checkSupportedSystem(file, script.options, platform);
  checkWire(file, script.options, session.wire);
  const given = givenOrUsage(script, parseScriptArguments(ownArguments), file, readyMade);

  try {
    await printedUntilOver(run(script, session.wire, given), log);
  }
  finally {
    session.wire.close();
  }

  return session;
};

export { runFile, resolvePackageToThisInstall, checkSupportedSystem };
