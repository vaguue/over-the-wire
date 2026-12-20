const SYSTEM_NAMES = {
  darwin: ['mac', 'macos', 'darwin'],
  linux: ['linux'],
  win32: ['windows', 'win32'],
};

const runsOn = (supportedSystems, platform) => {
  if (!Array.isArray(supportedSystems)) {
    return true;
  }

  const namesOfThisSystem = SYSTEM_NAMES[platform] ?? [platform];

  return supportedSystems.some(name => namesOfThisSystem.includes(String(name).toLowerCase()));
};

const unsupportedReason = (name, options, wire) => {
  const { protocols, supported_os: supportedSystems } = options ?? {};
  const spoken = wire?.speaks ?? [];
  const platform = wire?.system?.platform ?? process.platform;

  if (Array.isArray(protocols) && !protocols.some(protocol => spoken.includes(protocol))) {
    return `${name} works over ${protocols.join(', ')}, this wire speaks ${spoken.length > 0 ? spoken.join(', ') : 'none of them'}`;
  }

  if (!runsOn(supportedSystems, platform)) {
    return `${name} supports ${supportedSystems.join(', ')}, this system is ${platform}`;
  }

  return null;
};

const isAvailable = (options, wire) => {
  return unsupportedReason('It', options, wire) === null;
};

export { runsOn, unsupportedReason, isAvailable };
