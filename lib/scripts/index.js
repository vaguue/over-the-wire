import { run, Run, stopAll } from '#lib/scripts/runtime';
import { catalogue } from '#lib/scripts/catalogue';

const wrap = (script) => {
  return (wire, args) => {
    return run(script, wire, args);
  };
};

export const discovery = wrap(catalogue.discovery);

export const Scripts = {
  discovery,
};

export { run, Run, stopAll };
