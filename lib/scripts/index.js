import { Script, running, destroyAll, runsOn, unsupportedReason, isAvailable, requiredOption, elapsedMsSince } from '#lib/scripts/script';
import { SCRIPTS_VERSION } from '#lib/scripts/version';
import discovery, { options as discoveryOptions } from '#lib/scripts/discovery';
import arping, { options as arpingOptions } from '#lib/scripts/arping';
import arpScan, { options as arpScanOptions } from '#lib/scripts/arpScan';
import ping, { options as pingOptions } from '#lib/scripts/ping';
import traceroute, { options as tracerouteOptions } from '#lib/scripts/traceroute';
import synScan, { options as synScanOptions } from '#lib/scripts/synScan';
import dig, { options as digOptions } from '#lib/scripts/dig';

const catalogue = {
  discovery: { default: discovery, options: discoveryOptions },
  arping: { default: arping, options: arpingOptions },
  arpScan: { default: arpScan, options: arpScanOptions },
  ping: { default: ping, options: pingOptions },
  traceroute: { default: traceroute, options: tracerouteOptions },
  synScan: { default: synScan, options: synScanOptions },
  dig: { default: dig, options: digOptions },
};

export { Script, running, destroyAll, runsOn, unsupportedReason, isAvailable, requiredOption, elapsedMsSince, SCRIPTS_VERSION, catalogue, discovery, arping, arpScan, ping, traceroute, synScan, dig };
