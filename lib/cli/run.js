import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { openSession, installGlobals } from '#lib/cli/session';
import { exposePackage, importScript } from '#lib/cli/host';
import { parseScriptArguments, withoutSeparator } from '#lib/cli/scriptArguments';

const SYSTEM_NAMES = {
  darwin: ['mac', 'macos', 'darwin'],
  linux: ['linux'],
  win32: ['windows', 'win32'],
};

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

  const namesOfThisSystem = SYSTEM_NAMES[platform] ?? [platform];

  if (!supported.some(name => namesOfThisSystem.includes(String(name).toLowerCase()))) {
    throw unsupportedSystem(file, supported, platform);
  }
};

const defaultExportIsNotAFunction = (file, exported) => {
  const err = new Error(`${path.basename(file)} exports ${typeof exported} by default: a script exports the function to run, export default function (wire, args) { ... }`);
  err.code = 'ESCRIPT';
  return err;
};

const runFile = async (file, { iface = null, scriptArguments = [], platform = os.platform() } = {}) => {
  const session = openSession({ iface });
  const scriptPath = path.resolve(file);
  const ownArguments = withoutSeparator(scriptArguments);

  installGlobals(session.globals);
  resolvePackageToThisInstall();
  await session.loadFetchedScripts();

  process.argv = [process.argv[0], scriptPath, ...ownArguments];

  const script = await importScript(pathToFileURL(scriptPath).href);

  if (script.default === undefined) {
    return session;
  }

  if (typeof script.default != 'function') {
    throw defaultExportIsNotAFunction(file, script.default);
  }

  checkSupportedSystem(file, script.options, platform);
  await script.default(session.wire, parseScriptArguments(ownArguments));

  return session;
};

export { runFile, resolvePackageToThisInstall, checkSupportedSystem };
