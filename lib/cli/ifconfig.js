import { paintWith } from '#lib/cli/style';

const renderInterfaces = (interfaces, { color = false } = {}) => {
  const json = JSON.stringify(interfaces, null, 2);
  if (!color) return json;

  const paint = paintWith(color);
  return json.replace(/^( +)("[^"]+"): (.+?)(,?)$/gm, (_, indent, key, value, comma) => {
    const text = key === '"name"' ? paint.bold(paint.red(value)) : value;
    return `${indent}${paint.dim(key)}: ${text}${comma}`;
  });
};

export { renderInterfaces };
