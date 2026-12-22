#!/bin/sh
set -eu

OTW="$1"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

"$OTW" --version
"$OTW" docs icmp > "$WORKDIR/docs"
grep -qF "icmp.ECHO_REQUEST" "$WORKDIR/docs"

cat > "$WORKDIR/script.mjs" <<'SCRIPT'
import otw, { icmp } from 'over-the-wire';

export const options = {
  supported_os: ['linux', 'mac', 'windows'],
};

export default async function (wire, args) {
  const probe = wire.packet().ipv4({ src: '10.0.0.1', dst: args[0] }).icmp({ type: icmp.ECHO_REQUEST });
  const routes = await otw.system.getRoutingTable();

  console.log(`probe of ${probe.buffer.length} bytes for ${args[0]}, timeout ${args.timeout}, ${Object.keys(routes).length} routed interfaces`);
}
SCRIPT

"$OTW" -f "$WORKDIR/script.mjs" -- 8.8.8.8 -timeout 1000 > "$WORKDIR/probe"
grep -F "probe of 36 bytes for 8.8.8.8, timeout 1000" "$WORKDIR/probe"

printf 'dns.PORT\n.exit\n' | "$OTW" > "$WORKDIR/shell"
grep -qF "53" "$WORKDIR/shell"

echo "standalone otw works"
