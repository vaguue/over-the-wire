import { networkInterfaces } from 'node:os';
import bindings from '#lib/bindings';

/**
 * List local network interfaces, including those without an IP address.
 * @param {string} [name] Select one interface by name.
 * @returns {object[]|object|undefined} All interfaces, one interface, or undefined for an unknown name.
 */
export function ifconfig(name) {
  const addresses = networkInterfaces();
  const interfaces = bindings.getInterfaces();

  for (const iface of interfaces) {
    const entries = Object.hasOwn(addresses, iface.name) ? addresses[iface.name] : [];
    iface.addresses = entries.map(({ mac, internal, ...address }) => address);
  }

  return name === undefined ? interfaces : interfaces.find(iface => iface.name === name);
}
