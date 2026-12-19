import * as discovery from '#lib/scripts/discovery';
import * as arping from '#lib/scripts/arping';
import * as arpScan from '#lib/scripts/arpScan';
import * as ping from '#lib/scripts/ping';
import * as traceroute from '#lib/scripts/traceroute';
import * as synScan from '#lib/scripts/synScan';
import * as dig from '#lib/scripts/dig';

const catalogue = {
  discovery,
  arping,
  arpScan,
  ping,
  traceroute,
  synScan,
  dig,
};

export { catalogue };
