import { strict as assert } from 'node:assert';
import test from 'node:test';

import otw, { system, BluetoothWire } from '#lib/index';
import { normalizedMac, randomMac } from '#lib/mac';
import { main } from '#lib/cli/main';
import { runMac } from '#lib/cli/mac';

const FACTORY = 'f4:5c:89:11:22:33';
const SPOOFED = '02:00:00:aa:bb:cc';
const ANOTHER = '06:11:22:33:44:55';
const NOT_AN_INTERFACE = 'nope0';

const machine = ({ permanent = FACTORY, current = FACTORY } = {}) => {
  const state = { current, changes: [] };

  const fakes = {
    getMac: () => {
      return state.current;
    },
    permanentMac: () => {
      return permanent;
    },
    setMac: (iface, address) => {
      state.changes.push([iface, address]);
      state.current = address;
      return address;
    },
    randomMac: () => {
      return SPOOFED;
    },
  };

  return { state, wire: otw({ iface: 'eth0', system: fakes }) };
};

const codeOf = async (attempt) => {
  try {
    await attempt();
  }
  catch (err) {
    return err.code;
  }

  return null;
};

test('a MAC address is checked and written one way', () => {
  assert.equal(normalizedMac('02-00-00-AA-BB-CC'), SPOOFED);
  assert.equal(normalizedMac(SPOOFED), SPOOFED);

  for (const wrong of ['', 'zz:00:00:aa:bb:cc', '02:00:00:aa:bb', '02:00:00:aa:bb:cc:dd', '2:0:0:a:b:c', '01:00:5e:00:00:01', 'ff:ff:ff:ff:ff:ff', '00:00:00:00:00:00', null, 42]) {
    assert.throws(() => normalizedMac(wrong), { code: 'EINVAL' }, String(wrong));
  }
});

test('a random MAC address is one an interface can have and no vendor gave', () => {
  const addresses = Array.from({ length: 200 }, randomMac);

  for (const address of addresses) {
    const firstByte = parseInt(address.slice(0, 2), 16);

    assert.equal(normalizedMac(address), address);
    assert.equal(firstByte & 0x01, 0);
    assert.equal(firstByte & 0x02, 0x02);
  }

  assert.ok(new Set(addresses).size > 190);
});

test('the wire changes the MAC address of its interface and tells what it was', async () => {
  const { state, wire } = machine();

  assert.deepEqual(await wire.mac(), { iface: 'eth0', current: FACTORY, permanent: FACTORY, original: null });
  assert.deepEqual(await wire.changeMac(), { iface: 'eth0', was: FACTORY, now: SPOOFED });
  assert.deepEqual(await wire.changeMac('06-11-22-33-44-55'), { iface: 'eth0', was: SPOOFED, now: ANOTHER });
  assert.deepEqual(await wire.changeMac({ iface: 'eth1', address: SPOOFED }), { iface: 'eth1', was: ANOTHER, now: SPOOFED });
  assert.deepEqual(state.changes, [['eth0', SPOOFED], ['eth0', ANOTHER], ['eth1', SPOOFED]]);
  assert.deepEqual(await wire.mac(), { iface: 'eth0', current: SPOOFED, permanent: FACTORY, original: FACTORY });
});

test('restoring goes back to the address the wire found, however many changes there were', async () => {
  const startedWith = '0a:00:00:00:00:01';
  const { state, wire } = machine({ current: startedWith });

  await wire.changeMac();
  await wire.changeMac(ANOTHER);

  assert.deepEqual(await wire.restoreMac(), { iface: 'eth0', was: ANOTHER, now: startedWith });
  assert.equal(state.current, startedWith);
  assert.equal((await wire.mac()).original, null);
});

test('a wire that changed nothing restores the permanent address, and says so when there is none', async () => {
  const withHardware = machine({ current: SPOOFED });

  assert.deepEqual(await withHardware.wire.restoreMac(), { iface: 'eth0', was: SPOOFED, now: FACTORY });

  const virtual = machine({ current: SPOOFED, permanent: null });

  assert.equal(await codeOf(() => virtual.wire.restoreMac()), 'ENOORIGINAL');
  assert.deepEqual(virtual.state.changes, []);
});

test('a wrong address or a refusal of the system changes nothing and is remembered as nothing', async () => {
  const { state, wire } = machine();

  assert.equal(await codeOf(() => wire.changeMac('01:00:5e:00:00:01')), 'EINVAL');
  assert.deepEqual(state.changes, []);

  wire.system.setMac = () => {
    const err = new Error('Changing the MAC address of eth0 needs root');
    err.code = 'EPERM';
    throw err;
  };

  assert.equal(await codeOf(() => wire.changeMac()), 'EPERM');
  assert.equal((await wire.mac()).original, null);
});

test('what the wire knew about the network is forgotten after a change', async () => {
  const { wire } = machine();

  wire.lookups.set('routes', { startedAt: Date.now(), result: Promise.resolve([]) });
  await wire.changeMac();

  assert.equal(wire.lookups.size, 0);
});

test('the system answers with a code for an interface that does not exist and an address that is not one', () => {
  assert.throws(() => system.getMac(NOT_AN_INTERFACE), { code: 'ENODEV', message: `There is no interface called ${NOT_AN_INTERFACE}` });
  assert.throws(() => system.setMac(NOT_AN_INTERFACE, SPOOFED), { code: 'ENODEV' });
  assert.throws(() => system.setMac(NOT_AN_INTERFACE, 'not an address'), { code: 'EINVAL' });
});

test('a Bluetooth adapter has no MAC address to change', async () => {
  const wire = new BluetoothWire({ iface: 'hci0' });

  assert.equal(await codeOf(() => wire.changeMac()), 'ENOTSUPPORTED');
  assert.equal(await codeOf(() => wire.restoreMac()), 'ENOTSUPPORTED');
  assert.equal(await codeOf(() => wire.mac()), 'ENOTSUPPORTED');
});

test('otw mac shows the address, changes it, makes a random one and goes back', async () => {
  const calls = [];
  const handlers = {
    changeMac: (request) => {
      calls.push(request);
    },
  };

  await main(['mac'], handlers);
  await main(['-i', 'eth1', 'mac', 'random'], handlers);
  await main(['mac', SPOOFED], handlers);

  assert.deepEqual(calls, [
    { iface: null, action: undefined },
    { iface: 'eth1', action: 'random' },
    { iface: null, action: SPOOFED },
  ]);

  const { wire } = machine();

  assert.equal(await runMac({ wire }), `eth0: ${FACTORY} (permanent ${FACTORY})`);
  assert.equal(await runMac({ wire, action: 'random' }), `eth0: ${FACTORY} -> ${SPOOFED}`);
  assert.equal(await runMac({ wire, action: ANOTHER }), `eth0: ${SPOOFED} -> ${ANOTHER}`);
  assert.equal(await runMac({ wire, action: 'restore' }), `eth0: ${ANOTHER} -> ${FACTORY}`);

  const hidden = machine({ current: null, permanent: null });

  assert.equal(await runMac({ wire: hidden.wire }), 'eth0: unknown (permanent unknown)');
  await assert.rejects(runMac({ wire, action: 'tomorrow' }), { code: 'EMAC', reason: 'EINVAL' });
});
