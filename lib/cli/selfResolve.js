let packageEntries = {};

const initialize = (data) => {
  packageEntries = data.packageEntries;
};

const resolve = (specifier, context, nextResolve) => {
  if (Object.hasOwn(packageEntries, specifier)) {
    return { url: packageEntries[specifier], shortCircuit: true };
  }

  return nextResolve(specifier, context);
};

export { initialize, resolve };
