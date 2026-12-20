import { run, Run, stopAll } from '#lib/scripts/runtime';
import { catalogue } from '#lib/scripts/catalogue';

const wrap = (script) => {
  return (wire, args) => {
    return run(script, wire, args);
  };
};

export const discovery = wrap(catalogue.discovery);
export const arping = wrap(catalogue.arping);
export const arpScan = wrap(catalogue.arpScan);
export const ping = wrap(catalogue.ping);
export const traceroute = wrap(catalogue.traceroute);
export const synScan = wrap(catalogue.synScan);
export const dig = wrap(catalogue.dig);

export const Scripts = {
  discovery,
  arping,
  arpScan,
  ping,
  traceroute,
  synScan,
  dig,
};

export { run, Run, stopAll };
