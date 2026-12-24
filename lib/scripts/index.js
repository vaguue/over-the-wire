import { run, Run, stopAll } from '#lib/scripts/runtime';
import { catalogue } from '#lib/scripts/catalogue';
import { SCRIPTS_VERSION } from '#lib/scripts/version';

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
export const tun2socks = wrap(catalogue.tun2socks);

export const Scripts = {
  discovery,
  arping,
  arpScan,
  ping,
  traceroute,
  synScan,
  dig,
  tun2socks,
};

export { run, Run, stopAll, SCRIPTS_VERSION };
