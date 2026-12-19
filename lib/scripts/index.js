import { Script, running, destroyAll } from '#lib/scripts/script';
import discovery, { options as discoveryOptions } from '#lib/scripts/discovery';

const catalogue = {
  discovery: { default: discovery, options: discoveryOptions },
};

export { Script, running, destroyAll, catalogue, discovery };
