import { otw } from '#lib/wire';

const UNKNOWN = 'unknown';

const failure = (err) => {
  const reported = new Error(err.message);
  reported.code = 'EMAC';
  reported.reason = err.code;
  return reported;
};

const described = ({ iface, current, permanent }) => {
  return `${iface}: ${current ?? UNKNOWN} (permanent ${permanent ?? UNKNOWN})`;
};

const change = ({ iface, was, now }) => {
  return `${iface}: ${was ?? UNKNOWN} -> ${now}`;
};

const act = async (wire, action) => {
  if (action === undefined) {
    return described(await wire.mac());
  }

  if (action === 'restore') {
    return change(await wire.restoreMac());
  }

  if (action === 'random') {
    return change(await wire.changeMac());
  }

  return change(await wire.changeMac(action));
};

const runMac = async ({ iface = null, action, wire = otw({ iface }) }) => {
  try {
    return await act(wire, action);
  }
  catch (err) {
    if (err.code === undefined) {
      throw err;
    }

    throw failure(err);
  }
};

export { runMac };
