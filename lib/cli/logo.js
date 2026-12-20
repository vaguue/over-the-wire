import { paintWith } from '#lib/cli/style';

const SPIDER = [
  '                       ##**********##                       ',
  '                   ##******************##                   ',
  '                 #************************#                 ',
  '                #*********##%%%%##*********#                ',
  '               ********#%%%%%%%%%%%%#********               ',
  '              #*******%%%%%%%%%%%%%%%%*******#              ',
  '              *******%%%%%%%%%%%%%%%%%%*******              ',
  '             +******#%%%%%%%%%%%%%%%%%%#******+             ',
  '         +%%%%#*****#%%%%%%%%%%%%%%%%%%#*****#%%%%+         ',
  '      +%%%+ +%%#*****%%%%%%%%%%%%%%%%%%*****#%%+ +%%%+      ',
  '    +%%+  +%%+  +%%%=#%%@%%%%%%%%%%@%%#=%%%+  +%%+  +%%+    ',
  '   +%%  +%%+  +%%+  &&#%@%%%%%%%%%%@%#&&  +%%+  +%%+  %%+   ',
  '  %%%  +%%  +%%+   &&&  #%%%#  #%%%#  &&&   +%%+  %%+  %%%  ',
  ' +%%  +%%  +%%    =&&                  &&=    %%+  %%+  %%+ ',
  ' %%   %%  +%%     &&=    =&&    &&=    =&&     %%+  %%   %% ',
  '+%%  %%+  %%+    &&&   =&&&&&  &&&&&=   &&&    +%%  +%%  %%+',
  '%%+  %%   %%    &&&   &&=          =&&   &&&    %%   %%  +%%',
  '%%+  %%   %%   =&&  &&&              &&&  &&=   %%   %%  +%%',
  '+%%  %%   %%   &&&&&&=   #%%%%%%%%#   =&&&&&&   %%   %%  %%+',
  ' %%+ %%+  %%+  &&&&=   %%#:%%::%%:#%%   =&&&&  +%%  +%% +%% ',
  '  %% +%%   %%+        %%%%#%%::%%#%%%%        +%%   %%+ %%  ',
  '      +%%   %%+       %#::#%%%%%%#::#%       +%%   %%+      ',
  '       +%%+  %%%      %%:::%::::%:::%%      %%%  +%%+       ',
  '         +%%+  %%%+   %%%%%%%%%%%%%%%%   +%%%  +%%+         ',
  '           +++   +%%%++%%#:%%::%%:#%%++%%%+   +++           ',
  '                     ++%%%%%%%%%%%%%%++                     ',
];

const PAINT = [
  '                       eeccccccccccee                       ',
  '                   eeccccccccccccccccccee                   ',
  '                 ecccccccccccccccccccccccce                 ',
  '                ecccccccccllhhhhllccccccccce                ',
  '               cccccccclhhhhhhhhhhhhlcccccccc               ',
  '              eccccccchhhhhhhhhhhhhhhhccccccce              ',
  '              ccccccchhhhhhhhhhhhhhhhhhccccccc              ',
  '             mcccccclhhhhhhhhhhhhhhhhhhlccccccm             ',
  '         mlllleccccclhhhhhhhhhhhhhhhhhhlcccccellllm         ',
  '      mlllm mlleccccchhhhhhhhhhhhhhhhhhcccccellm mlllm      ',
  '    mllm  mllm  mlllwlhhEhhhhhhhhhhEhhlwlllm  mllm  mllm    ',
  '   mll  mllm  mllm  kkmhEqhhhhhhhhqEhmkk  mllm  mllm  llm   ',
  '  lll  mll  mllm   kkk  mhhhm  mhhhm  kkk   mllm  llm  lll  ',
  ' mll  mll  mll    wkk                  kkw    llm  llm  llm ',
  ' ll   ll  mll     kkw    wkk    kkw    wkk     llm  ll   ll ',
  'mll  llm  llm    kkk   wkkkkk  kkkkkw   kkk    mll  mll  llm',
  'llm  ll   ll    kkk   kkw          wkk   kkk    ll   ll  mll',
  'llm  ll   ll   wkk  kkk              kkk  kkw   ll   ll  mll',
  'mll  ll   ll   kkkkkkw   qrRRRRRRrq   wkkkkkk   ll   ll  llm',
  ' llm llm  llm  kkkkw   rRqdrRddRrdqRr   wkkkk  mll  mll mll ',
  '  ll mll   llm        rRRrqRrddrRqrRRr        mll   llm ll  ',
  '      mll   llm       RqddqRrrrrRqddqR       mll   llm      ',
  '       mllm  lll      RrdddRddddRdddrR      lll  mllm       ',
  '         mllm  lllm   rRrrRRrrrrRRrrRr   mlll  mllm         ',
  '           mmm   mlllmmrRqdrRddRrdqRrmmlllm   mmm           ',
  '                     mmllrRRRrrRRRrllmm                     ',
];

const SMALL_SPIDER = [
  '          ▁▄▇█    █▇▄▁          ',
  '        ▗▟   ▁▃▄▄▃▁   ▙▖        ',
  '       ▗   ▗▇      ▇▖   ▖       ',
  '       ▐  ▗          ▖  ▌       ',
  '    ▃▅▛▌  ▐          ▌  ▐▜▅▃    ',
  '  ▟▗▇▗▇▄▇▅▄▖█▄    ▄█▗▄▅▇▄▇▖▇▖▙  ',
  '▗ ▟ ▟▗ ▟▗█▟ █▃    ▃█ ▙█▖▙ ▖▙ ▙ ▖',
  ' ▟ ▟▐ ▟▐ ▗ ▟ ▗▇▖▗▇▖ ▙ ▖ ▌▙ ▌▙ ▙ ',
  '          ▐▗█▄▇▘▝▇▄█▖▌          ',
  '        ▟ ▟▗▇▛ ▅▅ ▜▇▖▙ ▙        ',
  '▖▖     ▖▙▄▇▟▝▄ ▄▄ ▄▘▙▇▄▟▗     ▗▗',
  '   ▙▙ ▙ ▖              ▗ ▟ ▟▟   ',
  '    ▇▂▅▖▄▙▃▖▐▆ ▆▆ ▆▌▗▃▟▄▗▅▂▇    ',
  '          ▇▀▙▂▁▅▅▁▂▟▀▇          ',
];

const SMALL_FRONT = [
  '          gggg    gggg          ',
  '        gg            gg        ',
  '       g                g       ',
  '       g                g       ',
  '    lll                  lll    ',
  '  l  ll  l krr    rrk l  ll  l  ',
  'l   l  l  k          k  l  l   l',
  '   l  l  k   kkkkkk   k  l  l   ',
  '           kk  kk  kk           ',
  '        k k rr    rr k k        ',
  ' l     l   r r rr r r   l     l ',
  '    l   l              l   l    ',
  '      ll ll          ll ll      ',
  '           l   rr   l           ',
];

const SMALL_BACK = [
  '              gggg              ',
  '          gggggggggggg          ',
  '        ggggg      ggggg        ',
  '        ggg          ggg        ',
  '       gggg          gggg       ',
  '   ll  lggg          gggl  ll   ',
  ' ll  l  ll krr    rrk ll  l  ll ',
  'll  l  l  kk        kk  l  l  ll',
  'l  l  l  kk  kk  kk  kk  l  l  l',
  'l  l  l  k kk rrrr kk k  l  l  l',
  'l  l  l kkk r r  r r kkk l  l  l',
  '   l  ll   r  r  r  r   ll  l   ',
  '    ll  l  rrrrrrrrrr  l  ll    ',
  '          l rrr  rrr l          ',
];

const GAP = '   ';
const NOTES_WIDTH = 45;
const PROMPT_ROWS = 2;

const BIG = { width: 60, height: 26, notesRow: 9 };
const SMALL = { width: 32, height: 14, notesRow: 4 };

const PHRASES = [
  'What if trees produce oxygen as a strategy to cultivate us, only to consume our bodies when we die and decompose?',
  'me ^= you, you ^= me, me ^= you',
  'Come to me, through fire and war',
  'I enter the pattern',
  'SYN. SYN. SYN.',
  'Who has 10.0.0.66? Tell no one',
  'I drink your milkshake!',
  'I\'ll take a UDP payload... and send it!',
  `There's a whole ocean of radio signals under our feet!`,
  'Prometheus was punished for giving the gift of knowledge to man',
  '38 ms. 39 ms. 40 ms. Well, looks like I win',
  'A packet once sent cannot be erased',
  'You must know both the address and the face',
  'You are strong, child, but I am beyond strength',
  'Before there was nothing, there were monsters',
  'Fall',
  'The bells are very loud today',
  `He's beginning to believe`,
];

const aPhrase = () => {
  return PHRASES[Math.floor(Math.random() * PHRASES.length)];
};

const wrap = (text, width) => {
  const lines = [];
  let line = '';

  for (const word of text.split(' ')) {
    const longer = line === '' ? word : `${line} ${word}`;

    if (line !== '' && longer.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = longer;
    }
  }

  return [...lines, line];
};

const INKS = {
  k: '1',
  w: '38;5;250',
  c: '38;5;248',
  e: '38;5;244',
  l: '38;5;243',
  m: '38;5;240',
  h: '38;5;238',
  E: '1;38;5;196',
  R: '38;5;196',
  r: '38;5;160',
  q: '38;5;124',
  d: '38;5;88',
};

const FRONT = { k: '39', g: '38;5;246', l: '38;5;242', r: '31' };
const BACK = { g: '48;5;246', l: '48;5;242', r: '41' };

const smallInk = (front, back) => {
  if (back === ' ') {
    return FRONT[front];
  }

  if (front === ' ') {
    return `7;${FRONT[back]}`;
  }

  return back === 'k' ? `7;${BACK[front]}` : `${FRONT[front]};${BACK[back]}`;
};

const paintedRow = (row, inkAt) => {
  let painted = '';
  let runStart = 0;

  for (let column = 1; column <= row.length; column++) {
    if (column < row.length && inkAt(column) === inkAt(runStart)) {
      continue;
    }

    const run = row.slice(runStart, column);
    const ink = inkAt(runStart);

    painted += ink === undefined ? run : `\x1b[${ink}m${run}\x1b[0m`;
    runStart = column;
  }

  return painted;
};

const logo = ({ color = false, size = BIG } = {}) => {
  if (size === SMALL) {
    return SMALL_SPIDER.map((row, index) => {
      return paintedRow(row, column => smallInk(SMALL_FRONT[index][column], SMALL_BACK[index][column]));
    });
  }

  return SPIDER.map((row, index) => {
    return color ? paintedRow(row, column => INKS[PAINT[index][column]]) : row;
  });
};

const sizeFor = ({ color, columns, rows }) => {
  const sizes = color ? [BIG, SMALL] : [BIG];

  return sizes.find(({ width, height }) => {
    return columns >= width + GAP.length + NOTES_WIDTH && rows >= height + PROMPT_ROWS;
  });
};

const banner = ({
  version,
  iface,
  color = false,
  columns = process.stdout.columns || 80,
  rows = process.stdout.rows || 24,
  phrase = aPhrase(),
}) => {
  const paint = paintWith(color);
  const size = sizeFor({ color, columns, rows });

  const title = iface ? `over-the-wire ${version}  on ${iface}` : `over-the-wire ${version}`;
  const phraseWidth = size ? Math.min(columns - size.width - GAP.length, NOTES_WIDTH * 2) : columns;

  const notes = [
    paint.bold(title),
    ...wrap(phrase, phraseWidth).map(line => paint.red(line)),
    '',
    paint.dim("p = wire.p.ipv4({ dst: 'github.com' }).icmp()"),
    paint.dim('r = wire.w(p).ex()'),
    paint.dim('r.ipv4.src'),
    '.docs icmp  .scripts  .ports  .help  .exit',
  ];

  if (size === undefined) {
    return notes.join('\n');
  }

  return logo({ color, size }).map((row, index) => {
    const note = notes[index - size.notesRow];
    return note === undefined || note.length === 0 ? row.trimEnd() : `${row}${GAP}${note}`;
  }).join('\n');
};

export { SPIDER, PAINT, logo, banner };
