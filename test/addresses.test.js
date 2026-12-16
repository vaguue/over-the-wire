import { strict as assert } from 'node:assert';
import test from 'node:test';

import otw, { addressesIn, system } from '#lib/index';

test('addressesIn enumerates every address of an IPv4 network, wherever in it the given address is', () => {
  assert.deepEqual([...addressesIn('192.168.1.9/30')], ['192.168.1.8', '192.168.1.9', '192.168.1.10', '192.168.1.11']);
  assert.deepEqual([...addressesIn('10.0.0.255/31')], ['10.0.0.254', '10.0.0.255']);
  assert.deepEqual([...addressesIn('10.0.0.1')], ['10.0.0.1']);
  assert.equal([...addressesIn('192.168.1.0/24')].length, 256);
  assert.equal([...addressesIn('192.168.1.0/24')].at(-1), '192.168.1.255');
});

test('addressesIn enumerates an IPv6 network', () => {
  assert.deepEqual([...addressesIn('fe80::aabb/126')], ['fe80::aab8', 'fe80::aab9', 'fe80::aaba', 'fe80::aabb']);
  assert.deepEqual([...addressesIn('2001:db8::ffff/127')], ['2001:db8::fffe', '2001:db8::ffff']);
  assert.deepEqual([...addressesIn('::1')], ['::1']);
});

test('addressesIn is lazy: a network too large to hold is walked one address at a time', () => {
  const everything = addressesIn('::/0');

  assert.equal(everything.next().value, '::');
  assert.equal(everything.next().value, '::1');

  const visited = [];

  for (const address of addressesIn('10.0.0.0/8')) {
    visited.push(address);

    if (visited.length == 3) {
      break;
    }
  }

  assert.deepEqual(visited, ['10.0.0.0', '10.0.0.1', '10.0.0.2']);
});

test('addressesIn refuses what is not a network', () => {
  for (const network of ['nonsense/24', '10.0.0.0/33', '10.0.0.0/', '10.0.0.0/2.5', '10.0.0.0/-1', 'fe80::/129']) {
    assert.throws(() => [...addressesIn(network)], { code: 'EINVAL', name: 'RangeError' }, network);
  }
});

test('addressesIn is reachable from the wire, the package and system', () => {
  assert.deepEqual([...otw().addressesIn('10.0.0.0/31')], ['10.0.0.0', '10.0.0.1']);
  assert.equal(otw.addressesIn, addressesIn);
  assert.equal(system.addressesIn, addressesIn);
});
