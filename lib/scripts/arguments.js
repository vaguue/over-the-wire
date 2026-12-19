const usageOf = (script) => {
  const words = [];

  for (const [name, { required = false, default: fallback }] of Object.entries(script.options?.args ?? {})) {
    if (required) {
      words.push(`<${name}>`);
    }
    else if (fallback === undefined) {
      words.push(`[--${name} ...]`);
    }
    else {
      words.push(`[--${name} ${fallback}]`);
    }
  }

  return words.join(' ');
};

const missingArgument = (script, name) => {
  const err = new Error(`${script.default.name} needs ${name}`);
  err.code = 'EARGUMENT';
  err.usage = usageOf(script);
  return err;
};

const givenArguments = (script, args) => {
  const declared = script.options?.args;

  if (declared === undefined) {
    return args;
  }

  const given = { ...args };
  let position = 0;

  for (const [name, { required = false, default: fallback }] of Object.entries(declared)) {
    if (required) {
      given[name] ??= args[position];
      position++;
    }

    given[name] ??= fallback;

    if (required && given[name] === undefined) {
      throw missingArgument(script, name);
    }
  }

  return given;
};

export { givenArguments, usageOf };
