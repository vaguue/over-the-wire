import { strict as assert } from 'node:assert';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import otw, { hcicommand, att, l2cap } from '#lib/index';

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.resolve('over-the-wire/package.json')));
const PEER_NAME = 'otw-peer';
const ADVERTISE_EVERY_100_MS_ON_ALL_CHANNELS = [0xa0, 0x00, 0xa0, 0x00, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0x07, 0x00];
const ACTIVE_SCAN_EVERY_10_MS = [0x01, 0x10, 0x00, 0x10, 0x00, 0x00, 0x00];
const ADVERTISING_DATA_LENGTH = 31;

const twoVirtualAdapters = process.env.OTW_BLUETOOTH_VIRTUAL === '1';
const skip = twoVirtualAdapters ? false : 'needs two virtual adapters, test/bluetooth-vm/run.sh starts a Linux with them';

const advertisingDataWith = (name) => {
  const structures = Buffer.concat([Buffer.from([2, 0x01, 0x06, name.length + 1, 0x09]), Buffer.from(name)]);
  const parameters = Buffer.alloc(1 + ADVERTISING_DATA_LENGTH);

  parameters[0] = structures.length;
  structures.copy(parameters, 1);

  return parameters;
};

const statusOf = async (wire, opcode, parameters = []) => {
  const command = wire.packet().hci().hcicommand({ opcode, parameters });
  const answer = await wire.send(command).expect(wire.filter().hcievent({ commandOpcode: opcode }), { timeout: 3000 });

  return answer?.layers.HCIEvent.returnParameters[0];
};

const recipeCode = (name) => {
  const recipe = fs.readFileSync(path.join(PACKAGE_ROOT, 'recipes', `${name}.md`), 'utf8');
  const [, code] = recipe.match(/```javascript\n([\s\S]*?)```/);
  return code;
};

const runRecipe = (name, recipeArguments, { stopAfterLines = Infinity, timeout = 20000 } = {}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'otw-bluetooth-'));
  const script = path.join(directory, `${name}.mjs`);

  fs.writeFileSync(script, recipeCode(name));

  return new Promise((resolve) => {
    const running = spawn(process.execPath, [path.join(PACKAGE_ROOT, 'bin', 'otw.js'), '-f', script, ...recipeArguments]);
    let stdout = '';
    let stderr = '';

    const giveUp = setTimeout(() => {
      running.kill('SIGKILL');
    }, timeout);

    running.stdout.on('data', (chunk) => {
      stdout += chunk;

      if (stdout.trim().split('\n').length >= stopAfterLines) {
        running.kill('SIGINT');
      }
    });

    running.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    running.on('close', (status) => {
      clearTimeout(giveUp);
      fs.rmSync(directory, { recursive: true });
      resolve({ status, lines: stdout.trim().split('\n'), stderr });
    });
  });
};

test('against two adapters of a real Linux', { skip }, async (t) => {
  const central = otw('hci0');
  const peripheral = otw('hci1');

  t.after(() => {
    central.close();
    peripheral.close();
  });

  const peerAddress = await peripheral.adapterAddress();

  await t.test('the system opens the sockets the wire describes', async () => {
    const openable = central.socketSupport().filter(({ available }) => available).map(({ type, protocol }) => `${type} ${protocol}`);

    assert.ok(openable.includes('raw hci'));
    assert.ok(openable.includes('seqpacket l2cap'));
    assert.ok(central.supports('send'));
    assert.match(peerAddress, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/);
    assert.notEqual(peerAddress, '00:00:00:00:00:00');
    assert.notEqual(await central.adapterAddress(), peerAddress);
  });

  await t.test('commands written to an HCI socket are carried out by the controller', async () => {
    assert.equal(await statusOf(peripheral, hcicommand.LE_SET_ADVERTISING_PARAMETERS, ADVERTISE_EVERY_100_MS_ON_ALL_CHANNELS), 0);
    assert.equal(await statusOf(peripheral, hcicommand.LE_SET_ADVERTISING_DATA, advertisingDataWith(PEER_NAME)), 0);
    assert.equal(await statusOf(peripheral, hcicommand.LE_SET_ADVERTISING_ENABLE, [1]), 0);
  });

  await t.test('an HCI socket reads the advertising of the other adapter while it scans', async () => {
    const controller = await central.socket().raw().hci();

    assert.deepEqual(controller.unsupported, []);

    const heard = controller.expect((packet) => {
      return (packet.layers.HCIEvent?.advertisingReports ?? []).some(({ address }) => address === peerAddress);
    }, { timeout: 5000 });

    assert.equal(await statusOf(central, hcicommand.LE_SET_SCAN_PARAMETERS, ACTIVE_SCAN_EVERY_10_MS), 0);
    assert.equal(await statusOf(central, hcicommand.LE_SET_SCAN_ENABLE, [1, 0]), 0);

    const report = (await heard).layers.HCIEvent.advertisingReports.find(({ address }) => address === peerAddress);

    assert.equal(report.name, PEER_NAME);
    assert.equal(await statusOf(central, hcicommand.LE_SET_SCAN_ENABLE, [0, 0]), 0);

    controller.destroy();
  });

  await t.test('the advertisers recipe lists it', async () => {
    const { lines, stderr } = await runRecipe('bluetooth-advertisers', [], { stopAfterLines: 1 });

    assert.match(lines[0], new RegExp(`^${peerAddress} +-?\\d+ dBm  ${PEER_NAME}$`), stderr);
    console.log(lines[0]);
  });

  await t.test('an L2CAP socket connects to it and ATT is spoken over the connection', async () => {
    const device = await central.socket().seqpacket().l2cap().connect({ address: peerAddress, cid: l2cap.CID_ATT });

    assert.deepEqual(device.unsupported, []);

    const answered = device.expect(central.filter().att({ opcode: [att.READ_BY_TYPE_RESPONSE, att.ERROR_RESPONSE] }), { timeout: 5000 });
    device.write(central.packet().att({ opcode: att.READ_BY_TYPE_REQUEST, startHandle: 0x0001, endHandle: 0xffff, uuid: '2a00' }));

    const answer = (await answered).layers.ATT;

    assert.equal(answer.opcodeName, 'READ_BY_TYPE_RESPONSE');
    assert.ok(answer.data.length > 2);

    device.destroy();
  });

  await t.test('the peripheral advertises again once the connection is gone', async () => {
    let status = null;

    for (let attempt = 0; attempt < 20 && status !== 0; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      status = await statusOf(peripheral, hcicommand.LE_SET_ADVERTISING_ENABLE, [1]);
    }

    assert.equal(status, 0);
  });

  await t.test('the GATT recipe reads the name of the device', async () => {
    const { status, lines, stderr } = await runRecipe('bluetooth-gatt', [peerAddress]);

    assert.equal(status, 0, stderr);
    assert.match(lines[0], /^handle 0x[0-9a-f]{4}  [0-9a-f]+  ".+"$/);
    console.log(lines[0]);
  });
});
