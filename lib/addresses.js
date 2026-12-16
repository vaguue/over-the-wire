import { isIPv4, isIPv6 } from 'node:net';

import bindings from '#lib/bindings';
import converters from '#lib/converters';

const { socket } = bindings;

const BITS_IN_A_BYTE = 8;
const DEFAULT_CONCURRENCY = 256;
const WILDCARD = '*';

const IPV4_OCTETS = 4;
const IPV4_OCTET_VALUES = 256;
const MAC_OCTETS = 6;
const MAC_OCTET_VALUES = 256;
const IPV6_GROUPS = 8;
const IPV6_GROUP_VALUES = 65536;
const IPV6_COMPRESSION = '::';

const invalid = (message) => {
  const err = new RangeError(message);
  err.code = 'EINVAL';
  return err;
};

const badNetwork = (network, reason) => {
  return invalid(`${network} is not a network: ${reason}`);
};

const badPattern = (pattern, reason) => {
  return invalid(`${pattern} is not an address pattern: ${reason}`);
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

const parseNetwork = (network) => {
  const [address, prefix] = String(network).split('/');
  const family = familyOfNetwork(network, address);
  const bytes = converters.inetPton(family, address);
  const addressBits = bytes.length * BITS_IN_A_BYTE;
  const hostBits = BigInt(addressBits - prefixLengthOf(network, prefix, addressBits));

  return {
    family,
    byteLength: bytes.length,
    first: (BigInt(`0x${bytes.toString('hex')}`) >> hostBits) << hostBits,
    count: 1n << hostBits,
  };
};

function* addressesOfNetwork({ family, byteLength, first, count }) {
  for (let offset = 0n; offset < count; offset++) {
    const hex = (first + offset).toString(16).padStart(byteLength * 2, '0');
    yield converters.inetNtop(family, Buffer.from(hex, 'hex'));
  }
}

const formatIPv4 = (octets) => {
  return octets.join('.');
};

const formatMac = (octets) => {
  return octets.map(octet => octet.toString(16).padStart(2, '0')).join(':');
};

const formatIPv6 = (groups) => {
  const bytes = Buffer.alloc(IPV6_GROUPS * 2);

  for (const [index, group] of groups.entries()) {
    bytes.writeUInt16BE(group, index * 2);
  }

  return converters.inetNtop(socket.AF_INET6, bytes);
};

const partsOf = (pattern, texts, { radix, values, digits }) => {
  return texts.map((text) => {
    if (text === WILDCARD) {
      return { first: 0, count: values };
    }

    if (!digits.test(text) || parseInt(text, radix) >= values) {
      throw badPattern(pattern, `"${text}" is neither ${WILDCARD} nor a part of an address`);
    }

    return { first: parseInt(text, radix), count: 1 };
  });
};

const ipv6GroupTexts = (pattern) => {
  const halves = pattern.split(IPV6_COMPRESSION);

  if (halves.length > 2) {
    throw badPattern(pattern, `${IPV6_COMPRESSION} appears more than once`);
  }

  const groupsOf = half => (half.length == 0 ? [] : half.split(':'));
  const head = groupsOf(halves[0]);

  if (halves.length == 1) {
    return head;
  }

  const tail = groupsOf(halves[1]);
  const compressed = IPV6_GROUPS - head.length - tail.length;

  if (compressed < 1) {
    throw badPattern(pattern, `${IPV6_COMPRESSION} stands for no group`);
  }

  return [...head, ...Array(compressed).fill('0'), ...tail];
};

const parsePattern = (given) => {
  const pattern = String(given);

  if (pattern.includes('.') && !pattern.includes(':')) {
    const texts = pattern.split('.');

    if (texts.length != IPV4_OCTETS) {
      throw badPattern(pattern, `an IPv4 address has ${IPV4_OCTETS} parts`);
    }

    return { format: formatIPv4, parts: partsOf(pattern, texts, { radix: 10, values: IPV4_OCTET_VALUES, digits: /^\d{1,3}$/ }) };
  }

  const texts = pattern.split(':');

  if (texts.length == MAC_OCTETS && !pattern.includes(IPV6_COMPRESSION) && texts.every(text => text === WILDCARD || text.length == 2)) {
    return { format: formatMac, parts: partsOf(pattern, texts, { radix: 16, values: MAC_OCTET_VALUES, digits: /^[0-9a-f]{2}$/i }) };
  }

  if (pattern.includes(':')) {
    const groups = ipv6GroupTexts(pattern);

    if (groups.length != IPV6_GROUPS) {
      throw badPattern(pattern, `an IPv6 address has ${IPV6_GROUPS} groups and a hardware address has ${MAC_OCTETS} parts of two digits`);
    }

    return { format: formatIPv6, parts: partsOf(pattern, groups, { radix: 16, values: IPV6_GROUP_VALUES, digits: /^[0-9a-f]{1,4}$/i }) };
  }

  throw badPattern(pattern, 'it is not an IPv4, an IPv6 or a hardware address');
};

function* addressesOfPattern({ format, parts }) {
  const offsets = parts.map(() => 0);

  while (true) {
    yield format(parts.map((part, index) => part.first + offsets[index]));

    let position = parts.length - 1;

    while (position >= 0 && offsets[position] == parts[position].count - 1) {
      offsets[position] = 0;
      position--;
    }

    if (position < 0) {
      return;
    }

    offsets[position]++;
  }
}

async function eachAsync(visit) {
  let index = 0;

  for await (const address of this) {
    await visit(address, index);
    index++;
  }
}

async function mapAsync(visit, { concurrency = DEFAULT_CONCURRENCY } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw invalid(`concurrency is a whole number from 1, not ${concurrency}`);
  }

  const results = [];
  let taken = 0;
  let stopped = false;

  const work = async () => {
    while (!stopped) {
      const index = taken;
      taken++;

      const step = await this.next();

      if (step.done) {
        stopped = true;
        return;
      }

      try {
        results[index] = await visit(step.value, index);
      }
      catch (err) {
        stopped = true;
        throw err;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, work));

  return results;
}

const withHelpers = (sequence) => {
  sequence.eachAsync = eachAsync;
  sequence.mapAsync = mapAsync;

  return sequence;
};

const notKnownYet = () => {
  const err = new Error('These addresses are not known yet: the network of the wire is looked up in the routing table. Use for await, eachAsync() or mapAsync(), or give the wire an interface');
  err.code = 'ENOTREADY';
  throw err;
};

async function* addressesOnceKnown(findAddresses) {
  yield* await findAddresses();
}

const addressesOf = (addresses) => {
  return withHelpers(addresses);
};

const addressesToBeFound = (findAddresses) => {
  const sequence = withHelpers(addressesOnceKnown(findAddresses));
  sequence[Symbol.iterator] = notKnownYet;

  return sequence;
};

const subnet = (network) => {
  return addressesOf(addressesOfNetwork(parseNetwork(network)));
};

const glob = (pattern) => {
  return addressesOf(addressesOfPattern(parsePattern(pattern)));
};

export { subnet, glob, addressesToBeFound, DEFAULT_CONCURRENCY };
export default { subnet, glob, addressesToBeFound, DEFAULT_CONCURRENCY };
