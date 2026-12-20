import { usageOf } from '#lib/scripts/arguments';
import { paintWith } from '#lib/cli/style';

const shellCall = (name, script) => {
  const fields = [];

  for (const [key, { required, default: value }] of Object.entries(script.options?.args ?? {})) {
    if (required) {
      fields.push(key);
    }
    else if (value !== undefined) {
      fields.push(`${key}: ${JSON.stringify(value)}`);
    }
  }

  const args = fields.length ? `, { ${fields.join(', ')} }` : '';
  return `Scripts.${name}(wire${args})`;
};

const renderScripts = (scripts, name, { color = false, repl = false } = {}) => {
  const paint = paintWith(color);
  const names = Object.keys(scripts).sort();
  const command = repl ? '.scripts' : 'otw scripts';
  const description = script => script.options?.description || 'No description available.';

  if (name) {
    if (!Object.hasOwn(scripts, name)) {
      const err = new Error(`No such script: ${name}. Use ${command} to list available scripts.`);
      err.code = 'ESCRIPT';
      throw err;
    }

    const script = scripts[name];
    const usage = usageOf(script);
    const separator = usage.startsWith('[') ? ' --' : '';

    return [
      `${paint.bold(name)}  ${description(script)}`,
      '',
      `  otw -s ${name}${separator} ${usage}`.trimEnd(),
      `  ${shellCall(name, script)}`,
    ].join('\n');
  }

  if (names.length === 0) {
    return 'No scripts available for this wire.';
  }

  const width = Math.max(...names.map(key => key.length)) + 2;
  const lines = [];

  for (const key of names) {
    const usage = usageOf(scripts[key]);
    lines.push(`${paint.bold(key.padEnd(width))}${description(scripts[key])}`);
    if (usage) {
      lines.push(' '.repeat(width) + paint.dim(usage));
    }
  }

  return [...lines, '', `Use ${command} <name> for command line and shell usage.`].join('\n');
};

export { renderScripts };
