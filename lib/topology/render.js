import { paintWith } from '#lib/cli/style';

const ICON_WIDTH = 9;
const ICON_HEIGHT = 4;
const LABEL_ROWS = 2;
const CELL_WIDTH = 22;
const ROW_GAP = 2;
const HUB_GAP = 7;
const MARGIN = 1;
const DOT_EVERY_COLUMNS = 4;
const DOT_EVERY_ROWS = 2;
const BACKGROUND_DOT = '·';
const BRAILLE_BLANK = 0x2800;
const DOTS_PER_COLUMN = 2;
const DOTS_PER_ROW = 4;
const BRAILLE_BITS = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]];
const ELLIPSIS = '…';
const HUB_KINDS = ['router', 'adapter'];

const ICONS = {
  computer: [
    '┌───────┐',
    '│░░░░░░░│',
    '└──┬─┬──┘',
    '  ═╧═╧═  ',
  ],
  router: [
    '         ',
    '┌───────┐',
    '│■■ ┃┃┃┃│',
    '└───────┘',
  ],
  cloud: [
    '  .───.  ',
    ' (     ) ',
    '(       )',
    " `─────' ",
  ],
  phone: [
    '  ┌───┐  ',
    '  │░░░│  ',
    '  │░░░│  ',
    '  └─○─┘  ',
  ],
  printer: [
    '  ┌───┐  ',
    '┌─┴───┴─┐',
    '│ ■     │',
    '└───────┘',
  ],
  media: [
    '┌───────┐',
    '│   ▶   │',
    '└───────┘',
    '   ═══   ',
  ],
  storage: [
    '┌───────┐',
    '│ ═════ │',
    '│ ═════ │',
    '└───────┘',
  ],
  adapter: [
    '         ',
    ' ╭─────╮ ',
    ' │  B  │ ',
    ' ╰─────╯ ',
  ],
  peripheral: [
    '         ',
    '  ╭───╮  ',
    '  │ • │  ',
    '  ╰───╯  ',
  ],
};

const FACTUAL = 'factual';
const INFERRED = 'inferred';

const INK_OF_LINK = {
  [FACTUAL]: 'red',
  [INFERRED]: 'dim',
};

const DOTS_BETWEEN_DOTS_OF_A_DOTTED_LINE = 3;
const SOLID = 1;
const LEGEND_LINE_DOTS = 8;

const LEGEND = [
  { kind: FACTUAL, meaning: 'factual: seen between the two' },
  { kind: INFERRED, meaning: 'inferred: concluded from what each one said' },
];

const strideOf = (kind) => {
  return kind === INFERRED ? DOTS_BETWEEN_DOTS_OF_A_DOTTED_LINE : SOLID;
};

const shortened = (text, width) => {
  return text.length <= width ? text : `${text.slice(0, width - 1)}${ELLIPSIS}`;
};

const titleOf = (device) => {
  return device.names[0] ?? device.addresses[0] ?? device.hardwareAddress ?? device.kind;
};

const subtitleOf = (device) => {
  if (device.names.length > 0 && device.addresses.length > 0) {
    return device.addresses[0];
  }

  if (device.kind === 'cloud') {
    return '';
  }

  return device.roles[0] ?? (device.hardwareAddress === titleOf(device) ? device.kind : device.hardwareAddress ?? device.kind);
};

class Canvas {
  constructor(columns, rows) {
    this.columns = columns;
    this.rows = rows;
    this.dots = Array.from({ length: rows }, () => new Array(columns).fill(0));
    this.inkOfDots = Array.from({ length: rows }, () => new Array(columns).fill(null));
    this.text = Array.from({ length: rows }, () => new Array(columns).fill(null));
    this.inkOfText = Array.from({ length: rows }, () => new Array(columns).fill(null));
  }

  dot(x, y, ink) {
    const column = Math.floor(x / DOTS_PER_COLUMN);
    const row = Math.floor(y / DOTS_PER_ROW);

    if (column < 0 || column >= this.columns || row < 0 || row >= this.rows) {
      return;
    }

    this.dots[row][column] |= BRAILLE_BITS[y % DOTS_PER_ROW][x % DOTS_PER_COLUMN];
    this.inkOfDots[row][column] = ink;
  }

  line(from, to, ink, every = SOLID) {
    const startX = from.column * DOTS_PER_COLUMN;
    const startY = from.row * DOTS_PER_ROW;
    const endX = to.column * DOTS_PER_COLUMN;
    const endY = to.row * DOTS_PER_ROW;
    const steps = Math.max(Math.abs(endX - startX), Math.abs(endY - startY), 1);

    for (let step = 0; step <= steps; step += every) {
      this.dot(Math.round(startX + (endX - startX) * step / steps), Math.round(startY + (endY - startY) * step / steps), ink);
    }
  }

  write(column, row, text, ink) {
    for (const [offset, character] of [...text].entries()) {
      const at = column + offset;

      if (row < 0 || row >= this.rows || at < 0 || at >= this.columns) {
        continue;
      }

      this.text[row][at] = character;
      this.inkOfText[row][at] = ink;
    }
  }

  writeCentered(centerColumn, row, text, ink) {
    this.write(centerColumn - Math.floor(text.length / 2), row, text, ink);
  }

  cellAt(row, column) {
    if (this.text[row][column] !== null) {
      return { character: this.text[row][column], ink: this.inkOfText[row][column] };
    }

    if (this.dots[row][column] !== 0) {
      return { character: String.fromCharCode(BRAILLE_BLANK + this.dots[row][column]), ink: this.inkOfDots[row][column] };
    }

    if (row % DOT_EVERY_ROWS === 0 && column % DOT_EVERY_COLUMNS === 0) {
      return { character: BACKGROUND_DOT, ink: 'dim' };
    }

    return { character: ' ', ink: null };
  }

  toLines(paint) {
    const lines = [];

    for (let row = 0; row < this.rows; row++) {
      let line = '';
      let run = '';
      let inkOfRun = null;

      for (let column = 0; column <= this.columns; column++) {
        const cell = column < this.columns ? this.cellAt(row, column) : { character: '', ink: undefined };

        if (cell.ink !== inkOfRun) {
          line += inkOfRun === null ? run : inkOfRun.split(' ').reduce((painted, ink) => paint[ink](painted), run);
          run = '';
          inkOfRun = cell.ink;
        }

        run += cell.character;
      }

      lines.push(line.trimEnd());
    }

    return lines;
  }
}

const rowsOf = (items, perRow) => {
  const rows = [];

  for (let start = 0; start < items.length; start += perRow) {
    rows.push(items.slice(start, start + perRow));
  }

  return rows;
};

const placeRow = (devices, row, columns, positions) => {
  const cell = Math.min(CELL_WIDTH, Math.floor((columns - 2 * MARGIN) / devices.length));
  const left = Math.floor((columns - cell * devices.length) / 2);

  for (const [index, device] of devices.entries()) {
    positions.set(device.id, { column: left + index * cell + Math.floor(cell / 2), row });
  }
};

const MOST_LINKED_IS_THE_CENTRE_FROM = 2;

const centreOf = (devices, links) => {
  const linked = id => links.filter(({ from, to }) => from === id || to === id).length;
  const hubs = devices.filter(({ kind }) => HUB_KINDS.includes(kind));

  if (hubs.length > 0) {
    return hubs;
  }

  const [mostLinked] = devices.filter(({ kind }) => kind !== 'cloud').sort((left, right) => linked(right.id) - linked(left.id));

  if (mostLinked === undefined || linked(mostLinked.id) < MOST_LINKED_IS_THE_CENTRE_FROM) {
    return [];
  }

  return [mostLinked];
};

const layoutOf = (devices, links, columns) => {
  const linked = id => links.filter(({ from, to }) => from === id || to === id).length;
  const hubs = centreOf(devices, links);
  const beyond = devices.filter(({ kind }) => kind === 'cloud');
  const leaves = devices.filter(device => !hubs.includes(device) && !beyond.includes(device)).sort((left, right) => linked(right.id) - linked(left.id));
  const perRow = Math.max(1, Math.floor((columns - 2 * MARGIN) / CELL_WIDTH));
  const blockHeight = ICON_HEIGHT + LABEL_ROWS;
  const positions = new Map();
  const leafRows = rowsOf(leaves, perRow);
  const hubRows = rowsOf([...hubs, ...beyond], perRow);
  const above = leafRows.filter((leavesOfRow, index) => index % 2 === 0).reverse();
  const below = leafRows.filter((leavesOfRow, index) => index % 2 === 1);
  const bands = [
    ...above.map(devicesOfRow => ({ devicesOfRow, gap: ROW_GAP })),
    ...hubRows.map(devicesOfRow => ({ devicesOfRow, gap: ROW_GAP })),
    ...below.map(devicesOfRow => ({ devicesOfRow, gap: ROW_GAP })),
  ];

  if (hubRows.length > 0 && above.length > 0) {
    bands[above.length - 1].gap = HUB_GAP;
  }

  if (hubRows.length > 0 && below.length > 0) {
    bands[above.length + hubRows.length - 1].gap = HUB_GAP;
  }

  let row = MARGIN;
  let lastGap = 0;

  for (const { devicesOfRow, gap } of bands) {
    placeRow(devicesOfRow, row, columns, positions);
    row += blockHeight + gap;
    lastGap = gap;
  }

  return { positions, rows: row - lastGap + MARGIN, centre: hubs.map(({ id }) => id) };
};

const anchorsOf = (from, to) => {
  const above = from.row <= to.row ? from : to;
  const below = above === from ? to : from;

  if (above.row === below.row) {
    const left = from.column <= to.column ? from : to;
    const right = left === from ? to : from;

    return [
      { column: left.column + Math.ceil(ICON_WIDTH / 2), row: left.row + 1.5 },
      { column: right.column - Math.floor(ICON_WIDTH / 2), row: right.row + 1.5 },
    ];
  }

  return [
    { column: above.column + 0.5, row: above.row + ICON_HEIGHT + LABEL_ROWS },
    { column: below.column + 0.5, row: below.row },
  ];
};

const LABEL_ROWS_FROM_THE_LEAF = 1.5;

const labelPlace = (leafEnd, otherEnd) => {
  const rows = otherEnd.row - leafEnd.row;

  if (rows === 0) {
    return { column: Math.round((leafEnd.column + otherEnd.column) / 2), row: Math.round(leafEnd.row) - 1 };
  }

  const along = Math.min(0.5, LABEL_ROWS_FROM_THE_LEAF / Math.abs(rows));

  return {
    column: Math.round(leafEnd.column + (otherEnd.column - leafEnd.column) * along),
    row: Math.round(leafEnd.row + rows * along),
  };
};

const LANE_ABOVE_THE_ROW = 0.75;

const standsBetween = (positions, from, to) => {
  const left = Math.min(from.column, to.column);
  const right = Math.max(from.column, to.column);

  return [...positions.values()].some(({ column, row }) => row === from.row && column > left && column < right);
};

const drawLink = (canvas, positions, from, to, ink, every = SOLID) => {
  if (from.row !== to.row || !standsBetween(positions, from, to)) {
    const [start, end] = anchorsOf(from, to);
    canvas.line(start, end, ink, every);
    return;
  }

  const lane = from.row - LANE_ABOVE_THE_ROW;
  const start = { column: from.column + 0.5, row: lane };
  const end = { column: to.column + 0.5, row: lane };

  canvas.line({ column: start.column, row: from.row }, start, ink, every);
  canvas.line(start, end, ink, every);
  canvas.line(end, { column: end.column, row: to.row }, ink, every);
};

const drawLabel = (canvas, positions, link, leafDevice, otherDevice) => {
  const leaf = positions.get(leafDevice.id);
  const other = positions.get(otherDevice.id);
  const alreadyUnderAnIcon = [leafDevice, otherDevice].some(device => [titleOf(device), subtitleOf(device)].includes(link.label));

  if (link.label === null || link.label === undefined || alreadyUnderAnIcon || leaf.row === other.row) {
    return;
  }

  const ends = anchorsOf(leaf, other);
  const leafEnd = leaf.row < other.row ? ends[0] : ends[1];
  const otherEnd = leafEnd === ends[0] ? ends[1] : ends[0];
  const { column, row } = labelPlace(leafEnd, otherEnd);

  canvas.writeCentered(column, row, link.label, 'dim');
};

const drawGraph = (devices, links, columns) => {
  const { positions, rows, centre } = layoutOf(devices, links, columns);
  const canvas = new Canvas(columns, rows);
  const byId = new Map(devices.map(device => [device.id, device]));
  const drawable = links.filter(({ from, to }) => positions.has(from) && positions.has(to));

  for (const link of drawable) {
    drawLink(canvas, positions, positions.get(link.from), positions.get(link.to), INK_OF_LINK[link.kind] ?? 'dim', strideOf(link.kind));
  }

  for (const device of devices) {
    const { column, row } = positions.get(device.id);
    const icon = ICONS[device.kind] ?? ICONS.computer;
    const ink = centre.includes(device.id) ? 'bold' : null;

    for (const [offset, iconRow] of icon.entries()) {
      const drawn = iconRow.trimEnd();
      const indent = drawn.length - drawn.trimStart().length;

      canvas.write(column - Math.floor(ICON_WIDTH / 2) + indent, row + offset, drawn.trimStart(), ink);
    }

    canvas.writeCentered(column, row + ICON_HEIGHT, shortened(titleOf(device), CELL_WIDTH - 2), 'bold');
    canvas.writeCentered(column, row + ICON_HEIGHT + 1, shortened(subtitleOf(device), CELL_WIDTH - 2), 'dim');
  }

  for (const link of drawable) {
    const fromIsTheCentre = centre.includes(link.from);

    drawLabel(canvas, positions, link, byId.get(fromIsTheCentre ? link.to : link.from), byId.get(fromIsTheCentre ? link.from : link.to));
  }

  return canvas;
};

const describedService = ({ type, instances, port, target, text }) => {
  const parts = [type];

  if (port !== null && port !== undefined) {
    parts.push(`port ${port}`);
  }

  if (target !== null && target !== undefined) {
    parts.push(`host ${target}`);
  }

  if (instances.length > 0) {
    parts.push(instances.map(instance => `"${instance}"`).join(', '));
  }

  if (text.length > 0) {
    parts.push(text.join(' '));
  }

  return parts.join('  ');
};

const describedDevice = (device, paint) => {
  const heading = [paint.bold(titleOf(device)), device.kind];

  if (device.hardwareAddress !== null && device.hardwareAddress !== titleOf(device)) {
    heading.push(device.hardwareAddress);
  }

  const lines = [heading.join('  ')];
  const facts = [
    ['names', device.names.slice(1)],
    ['addresses', device.addresses.filter(address => address !== titleOf(device) && address !== device.hardwareAddress)],
    ['roles', device.roles],
    ['open ports', device.openPorts],
    ['signal', device.signal === undefined || device.signal === null ? [] : [`${device.signal} dBm`]],
    ['details', Object.entries(device.details).map(([name, value]) => `${name} ${value}`)],
  ];

  for (const [name, values] of facts) {
    if (values.length > 0) {
      lines.push(`  ${paint.dim(name)}  ${values.join(', ')}`);
    }
  }

  for (const service of device.services) {
    lines.push(`  ${paint.dim('service')}  ${describedService(service)}`);
  }

  return lines;
};

const EVIDENCE = {
  traffic: 'frames between the two',
  connection: 'a connection',
  advertisement: 'heard advertising',
  forwarding: 'the router carries their packets',
  dhcp: 'given as its router over DHCP',
  arp: 'it asked for the router over ARP',
  heard: 'heard on the same link',
};

const legendOf = (links, paint) => {
  const kinds = LEGEND.filter(({ kind }) => links.some(link => link.kind === kind));

  return kinds.map(({ kind, meaning }) => {
    const sample = new Canvas(Math.ceil(LEGEND_LINE_DOTS / DOTS_PER_COLUMN), 1);

    sample.line({ column: 0, row: 0.5 }, { column: sample.columns - 0.5, row: 0.5 }, INK_OF_LINK[kind], strideOf(kind));

    return `${sample.toLines(paint)[0]} ${paint.dim(meaning)}`;
  }).join('   ');
};

const describedLink = (link, byId, paint) => {
  const facts = [link.evidence === undefined ? link.kind : `${link.kind}, ${EVIDENCE[link.evidence] ?? link.evidence}`];

  if (link.label !== null && link.label !== undefined) {
    facts.push(link.label);
  }

  if (link.transport !== null && link.transport !== undefined) {
    facts.push(link.transport);
  }

  if (link.packets > 0) {
    facts.push(`${link.packets} packets`);
  }

  return `${titleOf(byId.get(link.from))} ${paint.dim('──')} ${titleOf(byId.get(link.to))}  ${paint.dim(facts.join(', '))}`;
};

const MEDIUMS = [
  { medium: 'internet', title: 'Network' },
  { medium: 'bluetooth', title: 'Bluetooth' },
];

const render = ({ devices, links }, { columns = 80, color = false, details = true } = {}) => {
  const paint = paintWith(color);
  const byId = new Map(devices.map(device => [device.id, device]));
  const lines = [];

  for (const { medium, title } of MEDIUMS) {
    const devicesOfMedium = devices.filter(device => device.medium === medium);
    const linksOfMedium = links.filter(({ from }) => byId.get(from)?.medium === medium);

    if (devicesOfMedium.length === 0) {
      continue;
    }

    lines.push(paint.bold(paint.red(title)), '');

    if (columns >= CELL_WIDTH + 2 * MARGIN) {
      lines.push(...drawGraph(devicesOfMedium, linksOfMedium, columns).toLines(paint), '');
    }

    if (columns >= CELL_WIDTH + 2 * MARGIN && linksOfMedium.length > 0) {
      lines.push(legendOf(linksOfMedium, paint), '');
    }

    if (details) {
      for (const device of devicesOfMedium) {
        lines.push(...describedDevice(device, paint));
      }

      lines.push('');

      for (const link of linksOfMedium) {
        lines.push(describedLink(link, byId, paint));
      }

      lines.push('');
    }
  }

  if (lines.length === 0) {
    return paint.dim('Nothing was seen yet: no packet told who is on the network.');
  }

  return lines.join('\n').trimEnd();
};

export { render };
export default { render };
