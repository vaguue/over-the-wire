import { paintWith } from '#lib/cli/style';

const renderInterface = (iface, paint) => {
  const flags = [iface.up ? 'UP' : 'DOWN'];
  if (iface.running) flags.push('RUNNING');
  if (iface.internal) flags.push('LOOPBACK');

  const name = paint.bold(paint.red(iface.name));
  const mtu = iface.mtu === null ? '' : `  mtu ${iface.mtu}`;
  const lines = [`${name}: <${flags.join(',')}>${mtu}`];

  if (iface.mac) lines.push(`    ether  ${iface.mac}`);

  for (const { family, address, netmask, cidr, scopeid } of iface.addresses) {
    if (family === 'IPv6' || family === 6) {
      const scope = scopeid ? `  scopeid ${scopeid}` : '';
      lines.push(`    inet6  ${cidr ?? address}${scope}`);
    }
    else {
      lines.push(`    inet   ${address}  netmask ${netmask}`);
    }
  }

  return lines.join('\n');
};

const renderInterfaces = (interfaces, { color = false } = {}) => {
  const paint = paintWith(color);
  const list = Array.isArray(interfaces) ? interfaces : [interfaces];
  return list.map(iface => renderInterface(iface, paint)).join('\n\n');
};

export { renderInterfaces };
