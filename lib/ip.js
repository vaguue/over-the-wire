import { isIPv4, isIPv6 } from 'node:net';

import bindings from '#lib/bindings';
import converters from '#lib/converters';

const { socket } = bindings;

function toLong(addr) {
  return addr.split('.').reduce((a, o) => ((a << 8) + (+o & 255)) >>> 0, 0);
}

function prefixMask(len) {
  return len ? (0xffffffff << (32 - len)) >>> 0 : 0;
}

function ipv4Contains(cidr, ip) {
  const [net, len] = cidr.split('/');
  const mask = prefixMask(+len);
  return (toLong(ip) & mask) === (toLong(net) & mask);
}

function v6buf(a) {
  if (a === '::') return Buffer.alloc(16);
  const [h, t] = a.split('::');
  const head = h ? h.split(':') : [];
  const tail = t ? t.split(':') : [];
  const miss = 8 - head.length - tail.length;
  const parts = [...head, ...Array(miss).fill('0'), ...tail].map(x => parseInt(x || '0', 16));
  const b = Buffer.alloc(16);
  parts.forEach((p, i) => b.writeUInt16BE(p, i * 2));
  return b;
}

function ipv6Contains(cidr, ip) {
  const [net, lenStr] = cidr.split('/');
  const len = +lenStr;
  const a = v6buf(ip);
  const n = v6buf(net);
  const bytes = len >> 3;
  const bits = len & 7;
  for (let i = 0; i < bytes; i++) if (a[i] !== n[i]) return false;
  if (!bits) return true;
  const mask = (0xff << (8 - bits)) & 0xff;
  return (a[bytes] & mask) === (n[bytes] & mask);
}

function cidrContains(cidr, ip) {
  return cidr.includes(':') ? ipv6Contains(cidr, ip) : ipv4Contains(cidr, ip);
}

const BITS_IN_A_BYTE = 8;

const badNetwork = (network, reason) => {
  const err = new RangeError(`${network} is not a network: ${reason}`);
  err.code = 'EINVAL';
  return err;
};

const familyOfNetwork = (network, address) => {
  if (isIPv4(address)) {
    return socket.AF_INET;
  }

  if (isIPv6(address)) {
    return socket.AF_INET6;
  }

  throw badNetwork(network, `${address} is neither an IPv4 nor an IPv6 address`);
};

const prefixLengthOf = (network, prefix, addressBits) => {
  if (prefix === undefined) {
    return addressBits;
  }

  const prefixLength = Number(prefix);

  if (prefix.length == 0 || !Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > addressBits) {
    throw badNetwork(network, `the prefix length is a whole number from 0 to ${addressBits}`);
  }

  return prefixLength;
};

function* addressesIn(network) {
  const [address, prefix] = String(network).split('/');
  const family = familyOfNetwork(network, address);
  const bytes = converters.inetPton(family, address);
  const addressBits = bytes.length * BITS_IN_A_BYTE;
  const hostBits = BigInt(addressBits - prefixLengthOf(network, prefix, addressBits));
  const first = (BigInt(`0x${bytes.toString('hex')}`) >> hostBits) << hostBits;
  const count = 1n << hostBits;

  for (let offset = 0n; offset < count; offset++) {
    const hex = (first + offset).toString(16).padStart(bytes.length * 2, '0');
    yield converters.inetNtop(family, Buffer.from(hex, 'hex'));
  }
}

export { toLong, cidrContains, addressesIn };
export default { toLong, cidrContains, addressesIn };
