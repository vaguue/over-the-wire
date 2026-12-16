import { strict as assert } from 'node:assert';
import test from 'node:test';

import otw, { glob, BluetoothWire } from '#lib/index';
import { subnet } from '#lib/addresses';

const wireOn = ({ iface = null, entries } = {}) => {
  return otw({
    iface,
    system: {
      platform: 'darwin',
      networkInterfaces() {
        return { en0: entries };
      },
      async getRoutingTable() {
        return {
          en0: [{ destination: 'default', gateway: '192.168.1.1', prefixLength: 0, family: 'AF_INET', flags: ['U', 'G'], metric: 0 }],
        };
      },
    },
  });
};

const HOME = [
  { address: 'fe80::1', family: 'IPv6', cidr: 'fe80::1/64', mac: 'aa:aa:aa:aa:aa:01', internal: false },
  { address: '192.168.1.36', family: 'IPv4', cidr: '192.168.1.36/30', mac: 'aa:aa:aa:aa:aa:01', internal: false },
];

test('subnet() lists every address of an IPv4 network, wherever in it the given address is', () => {
  assert.deepEqual([...subnet('192.168.1.9/30')], ['192.168.1.8', '192.168.1.9', '192.168.1.10', '192.168.1.11']);
  assert.deepEqual([...subnet('10.0.0.255/31')], ['10.0.0.254', '10.0.0.255']);
  assert.deepEqual([...subnet('10.0.0.1')], ['10.0.0.1']);
  assert.equal([...subnet('192.168.1.0/24')].length, 256);
  assert.equal([...subnet('192.168.1.0/24')].at(-1), '192.168.1.255');
});

test('subnet() lists an IPv6 network', () => {
  assert.deepEqual([...subnet('fe80::aabb/126')], ['fe80::aab8', 'fe80::aab9', 'fe80::aaba', 'fe80::aabb']);
  assert.deepEqual([...subnet('2001:db8::ffff/127')], ['2001:db8::fffe', '2001:db8::ffff']);
  assert.deepEqual([...subnet('::1')], ['::1']);
});

test('the addresses are made one at a time, so a network too large to hold can be walked', () => {
  const everything = subnet('::/0');

  assert.equal(everything.next().value, '::');
  assert.equal(everything.next().value, '::1');

  const visited = [];

  for (const address of glob('10.*.*.*')) {
    visited.push(address);

    if (visited.length == 3) {
      break;
    }
  }

  assert.deepEqual(visited, ['10.0.0.0', '10.0.0.1', '10.0.0.2']);
});

test('subnet() refuses what is not a network, at the call', () => {
  for (const network of ['nonsense/24', '10.0.0.0/33', '10.0.0.0/', '10.0.0.0/2.5', '10.0.0.0/-1', 'fe80::/129']) {
    assert.throws(() => subnet(network), { code: 'EINVAL', name: 'RangeError' }, network);
  }
});

test('glob() fills the stars of an IPv4, a hardware or an IPv6 address, the last one changing first', () => {
  assert.deepEqual([...glob('192.168.1.7')], ['192.168.1.7']);
  assert.equal([...glob('192.168.*.1')].length, 256);
  assert.deepEqual([...glob('192.168.*.1')].slice(0, 2), ['192.168.0.1', '192.168.1.1']);
  assert.equal([...glob('192.168.*.1')].at(-1), '192.168.255.1');
  assert.deepEqual([...glob('10.0.*.*')].slice(255, 257), ['10.0.0.255', '10.0.1.0']);

  assert.equal([...glob('a4:c1:38:00:00:*')].length, 256);
  assert.deepEqual([...glob('A4:C1:38:00:00:*')].slice(9, 11), ['a4:c1:38:00:00:09', 'a4:c1:38:00:00:0a']);
  assert.equal(glob('a4:c1:38:*:*:*').next().value, 'a4:c1:38:00:00:00');

  assert.deepEqual([...glob('fe80::*')].slice(0, 2), ['fe80::', 'fe80::1']);
  assert.equal([...glob('fe80::*')].at(-1), 'fe80::ffff');
  assert.equal(glob('2001:db8:*::1').next().value, '2001:db8::1');
});

test('glob() refuses what is not an address pattern, at the call', () => {
  for (const pattern of ['nonsense', '192.168.1', '192.168.1.256', '192.168.1.1*', 'a4:c1:38:*:*', 'a4:c1:38:zz:00:00', 'fe80::1::2', '1:2:3:4:5:6:7:8:9', '']) {
    assert.throws(() => glob(pattern), { code: 'EINVAL', name: 'RangeError' }, pattern);
  }
});

test('eachAsync visits one address at a time, in order', async () => {
  const events = [];

  await glob('10.0.0.*').eachAsync(async (address, index) => {
    if (index < 3) {
      events.push(`start ${address}`);
      await new Promise(resolve => setTimeout(resolve, 3 - index));
      events.push(`end ${address}`);
    }
  });

  assert.deepEqual(events, ['start 10.0.0.0', 'end 10.0.0.0', 'start 10.0.0.1', 'end 10.0.0.1', 'start 10.0.0.2', 'end 10.0.0.2']);
});

test('mapAsync visits in parallel up to its limit and returns the results in the order of the addresses', async () => {
  let running = 0;
  let mostAtOnce = 0;

  const visit = async (address, index) => {
    running++;
    mostAtOnce = Math.max(mostAtOnce, running);
    await new Promise(resolve => setTimeout(resolve, (index * 7) % 5));
    running--;

    return `${index}:${address}`;
  };

  const limited = await subnet('10.0.0.0/27').mapAsync(visit, { concurrency: 4 });

  assert.equal(mostAtOnce, 4);
  assert.deepEqual(limited, [...subnet('10.0.0.0/27')].map((address, index) => `${index}:${address}`));

  mostAtOnce = 0;
  const byDefault = await glob('10.0.*.*').mapAsync(visit);

  assert.equal(mostAtOnce, 256);
  assert.equal(byDefault.length, 65536);
  assert.equal(byDefault.at(-1), '65535:10.0.255.255');
});

test('mapAsync stops taking addresses when a visit fails, and refuses a limit that is not one', async () => {
  const visited = [];

  await assert.rejects(glob('10.*.*.*').mapAsync(async (address) => {
    visited.push(address);
    throw new Error(`no ${address}`);
  }, { concurrency: 2 }), /no 10\.0\.0\.[01]/);

  assert.ok(visited.length <= 2);

  await assert.rejects(glob('10.0.0.*').mapAsync(async () => {}, { concurrency: 0 }), { code: 'EINVAL' });
});

test('wire.subnet() is the network of the interface of the wire, IPv4 when it has one', () => {
  const wire = wireOn({ iface: 'en0', entries: HOME });

  assert.deepEqual([...wire.subnet()], ['192.168.1.36', '192.168.1.37', '192.168.1.38', '192.168.1.39']);
  assert.deepEqual([...wire.subnet('10.0.0.0/31')], ['10.0.0.0', '10.0.0.1']);

  const onlyIPv6 = wireOn({ iface: 'en0', entries: [{ address: 'fe80::1', family: 'IPv6', cidr: 'fe80::1/127', internal: false }] });
  assert.deepEqual([...onlyIPv6.subnet()], ['fe80::', 'fe80::1']);

  assert.throws(() => wireOn({ iface: 'en0', entries: [] }).subnet(), { code: 'ENOADDRESS' });
});

test('wire.subnet() without an interface asks the routing table: for await and the helpers work, a plain for says why it cannot', async () => {
  const expected = ['192.168.1.36', '192.168.1.37', '192.168.1.38', '192.168.1.39'];
  const wire = wireOn({ entries: HOME });

  const awaited = [];

  for await (const address of wire.subnet()) {
    awaited.push(address);
  }

  assert.deepEqual(awaited, expected);
  assert.deepEqual(await wire.subnet().mapAsync(async address => address), expected);

  const visited = [];
  await wire.subnet().eachAsync(async (address) => {
    visited.push(address);
  });
  assert.deepEqual(visited, expected);

  assert.throws(() => [...wire.subnet()], { code: 'ENOTREADY', message: /for await, eachAsync\(\) or mapAsync\(\)/ });

  assert.deepEqual([...wire.subnet('10.0.0.0/31')], ['10.0.0.0', '10.0.0.1']);
});

test('a Bluetooth wire has no subnet, and glob is on the package', () => {
  assert.throws(() => new BluetoothWire({ iface: 'hci0' }).subnet(), { code: 'ENOTSUPPORTED' });
  assert.equal(otw.glob, glob);
});
