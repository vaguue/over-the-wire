import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';

import { openSession, installGlobals } from '#lib/cli/session';
import { exposePackage, importScript } from '#lib/cli/host';
import { runsOn, unsupportedReason } from '#lib/scripts/index';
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
  const err = new Error(`${path.basename(file)} exports ${typeof exported} by default: a script exports the function to run, export default function (wire, args) { ... }`);
  err.code = 'ESCRIPT';
  return err;
};

const OWN_EVENTS_OF_A_SCRIPT = ['end', 'error', 'close'];

const printedUntilClosed = (running, log) => {
  return new Promise((resolve, reject) => {
    running.on('event', (event, value) => {
      if (OWN_EVENTS_OF_A_SCRIPT.includes(event)) {
        return;
      }

      log(event, value);
    });

    running.once('end', (result) => {
      if (result !== undefined) {
        log(result);
      }
    });

    running.once('error', () => {});

    running.once('close', (err) => {
      if (err instanceof Error) {
        reject(err);
        return;
      }

      resolve();
    });
  });
};

const checkWire = (file, options, wire) => {
  const reason = unsupportedReason(path.basename(file), { protocols: options?.protocols }, wire);

  if (reason !== null) {
    const err = new Error(reason);
    err.code = 'EUNSUPPORTEDWIRE';
    throw err;
  }
};

const loadedScript = (file, scriptPath, catalogue) => {
  if (!fs.existsSync(scriptPath) && Object.hasOwn(catalogue, file)) {
    return catalogue[file];
  }

  return importScript(pathToFileURL(scriptPath).href);
};

const runFile = async (file, { iface = null, scriptArguments = [], platform = os.platform(), log = console.log } = {}) => {
  const session = openSession({ iface });
  const scriptPath = path.resolve(file);
  const ownArguments = withoutSeparator(scriptArguments);

  installGlobals(session.globals);
  resolvePackageToThisInstall();

  process.argv = [process.argv[0], scriptPath, ...ownArguments];

  const script = await loadedScript(file, scriptPath, await session.loadFetchedScripts());

  if (script.default === undefined) {
    return session;
  }

  if (typeof script.default != 'function') {
    throw defaultExportIsNotAFunction(file, script.default);
  }

  checkSupportedSystem(file, script.options, platform);
  checkWire(file, script.options, session.wire);
  const returned = await script.default(session.wire, parseScriptArguments(ownArguments));

  if (!(returned instanceof EventEmitter)) {
    return session;
  }

  try {
    await printedUntilClosed(returned, log);
  }
  finally {
    session.wire.close();
  }

  return session;
};

export { runFile, resolvePackageToThisInstall, checkSupportedSystem };
