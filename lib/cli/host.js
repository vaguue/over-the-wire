import fs from 'node:fs';
import nodeModule from 'node:module';

const packageVersion = () => {
  const manifest = fs.readFileSync(new URL(import.meta.resolve('over-the-wire/package.json')), 'utf8');
  return JSON.parse(manifest).version;
};

const exposePackage = () => {
  if (typeof nodeModule.register != 'function') {
    return false;
  }

  nodeModule.register(import.meta.resolve('#lib/cli/selfResolve'), {
    data: {
      packageEntries: {
        'over-the-wire': import.meta.resolve('#lib/index'),
        'over-the-wire/scripts': import.meta.resolve('#lib/scripts/index'),
      },
    },
  });

  return true;
};

const importScript = (url) => {
  return import(url);
};

const upgrade = async ({ log = console.log } = {}) => {
  log('This otw was installed through npm. Update it with: npm install --global over-the-wire@latest');
  return false;
};

export { packageVersion, exposePackage, importScript, upgrade };
