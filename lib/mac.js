import { randomBytes } from 'node:crypto';

import bindings from '#lib/bindings';

const { getMacAddress, getPermanentMacAddress, setMacAddress } = bindings;

const MAC_LENGTH = 6;
const MAC_PATTERN = /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i;
const UNSET_MAC = '00:00:00:00:00:00';
const MAC_HIDDEN_BY_THE_SYSTEM = '02:00:00:00:00:00';
const MULTICAST_BIT = 0x01;
const LOCALLY_ADMINISTERED_BIT = 0x02;

const macError = (code, message) => {
  const err = new Error(message);
  err.code = code;
  return err;
};

const explanations = {
  EPERM: (iface) => `Changing the MAC address of ${iface} needs root (CAP_NET_ADMIN on Linux)`,
  EACCES: (iface) => `Changing the MAC address of ${iface} needs root (CAP_NET_ADMIN on Linux)`,
  EBUSY: (iface) => `${iface} does not take a new MAC address while it is up: bring it down, change the address, bring it up`,
  ENODEV: (iface) => `There is no interface called ${iface}`,
  ENXIO: (iface) => `There is no interface called ${iface}`,
  EADDRNOTAVAIL: (iface) => `${iface} does not accept this MAC address`,
};

const codes = {
  EACCES: 'EPERM',
  ENXIO: 'ENODEV',
};

const explained = (err, iface, attempt) => {
  const explain = explanations[err.code];

  if (explain === undefined) {
    return macError(err.code, `Could not ${attempt} the MAC address of ${iface}: ${err.message}`);
  }

  return macError(codes[err.code] ?? err.code, explain(iface));
};

const asked = (attempt, iface, ask) => {
  try {
    return ask();
  }
  catch (err) {
    throw explained(err, iface, attempt);
  }
};

/**
 * Checks a MAC address and writes it the way the rest of the library does.
 * @param {string} address - Six bytes in hex, separated by ':' or '-'.
 * @returns {string} Lower case, separated by ':'.
 * @throws {Error} EINVAL when it is not a MAC address an interface can have.
 */
const normalizedMac = (address) => {
  if (typeof address != 'string' || !MAC_PATTERN.test(address)) {
    throw macError('EINVAL', `Expected a MAC address like 02:00:00:aa:bb:cc, got ${JSON.stringify(address)}`);
  }

  const normalized = address.toLowerCase().replaceAll('-', ':');
  const firstByte = parseInt(normalized.slice(0, 2), 16);

  if ((firstByte & MULTICAST_BIT) !== 0) {
    throw macError('EINVAL', `${normalized} is a multicast address: an interface cannot have it, the first byte must be even`);
  }

  if (normalized === UNSET_MAC) {
    throw macError('EINVAL', `${normalized} is not an address an interface can have`);
  }

  return normalized;
};

/**
 * A random MAC address an interface can have: unicast and locally administered,
 * so it never collides with an address a vendor gave to a device.
 * @returns {string}
 */
const randomMac = () => {
  const bytes = randomBytes(MAC_LENGTH);
  bytes[0] = (bytes[0] | LOCALLY_ADMINISTERED_BIT) & ~MULTICAST_BIT;

  return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join(':');
};

/**
 * The MAC address an interface has now.
 * @param {string} iface
 * @returns {?string} null when the interface has none, or when the system hides it:
 * macOS can answer 02:00:00:00:00:00 to a process that may not know the address.
 * @throws {Error} ENODEV when there is no such interface.
 */
const getMac = (iface) => {
  const address = asked('read', iface, () => getMacAddress(iface));

  if (address === null || address === UNSET_MAC || address === MAC_HIDDEN_BY_THE_SYSTEM) {
    return null;
  }

  return address;
};

/**
 * The MAC address the hardware was made with, whatever the interface has now.
 * @param {string} iface
 * @returns {?string} null when the system does not tell, as for a virtual interface.
 */
const permanentMac = (iface) => {
  return asked('read', iface, () => getPermanentMacAddress(iface));
};

/**
 * Gives an interface another MAC address. Needs root.
 * @param {string} iface
 * @param {string} address
 * @returns {string} The address the interface has now.
 * @throws {Error} EINVAL, EPERM, ENODEV, EBUSY, ENOTSUPPORTED, or ENOTCHANGED when the system
 * took the request and kept the old address.
 */
const setMac = (iface, address) => {
  const wanted = normalizedMac(address);

  asked('change', iface, () => setMacAddress(iface, wanted));

  const now = getMac(iface);

  if (now !== null && now !== wanted) {
    throw macError('ENOTCHANGED', `${iface} took the request and kept ${now}: the driver does not let this address be changed`);
  }

  return wanted;
};

export { getMac, permanentMac, setMac, randomMac, normalizedMac, macError };
export default { getMac, permanentMac, setMac, randomMac, normalizedMac };
