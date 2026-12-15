import { randomInt } from 'node:crypto';

const FIRST_EPHEMERAL_PORT = 49152;
const PORT_LIMIT = 0x10000;
const UINT16_LIMIT = 0x10000;
const UINT32_LIMIT = 0x100000000;

const ephemeralPort = () => {
  return randomInt(FIRST_EPHEMERAL_PORT, PORT_LIMIT);
};

const randomUint16 = () => {
  return randomInt(1, UINT16_LIMIT);
};

const randomUint32 = () => {
  return randomInt(1, UINT32_LIMIT);
};

export { ephemeralPort, randomUint16, randomUint32, FIRST_EPHEMERAL_PORT };
export default { ephemeralPort, randomUint16, randomUint32, FIRST_EPHEMERAL_PORT };
