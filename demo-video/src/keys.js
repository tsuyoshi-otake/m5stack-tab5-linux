// keys.js -- the M5Stack Tab5 Keyboard (A164): 70 keys in a 14 x 5 matrix.
//
// The key positions are the logical (row, col) of the firmware's key map as
// the kernel driver has it (linux/tab5/0098-keyboard-tab5-stm32.patch,
// tab5kbd_map).  The legends are the ones printed on the white strip above
// each row of the real unit: the main character in black, the character typed
// with `sym` held in blue, and coloured tags for the named keys.
//
// Dimensions in mm, measured from M5Stack's A164 drawing; the origin is the
// keyboard's top-left corner (the edge that meets the Tab5), x to the right,
// z toward the user.

export const KB_W = 128.0;
export const KB_D = 57.95;
export const KB_H = 11.99;
export const KEY_TRAVEL = 0.9;
export const KEY_W = 6.7;
export const KEY_D = 4.9;
export const KEY_RISE = 1.2; // key tops stand this far above the deck

export const COL_X0 = 8.03; // centre of column 0
export const COL_PITCH = 8.573;
export const ROW_Z = [13.7, 22.8, 31.6, 40.7, 49.8]; // key row centres
export const STRIP_Z = [9.07, 18.1, 27.2, 36.0, 45.1]; // legend strip centres
export const STRIP_H = 3.0;
export const STRIP_X0 = 4.1;
export const STRIP_X1 = 123.6;
export const LEDS = [
  { x: 16.6, z: 54.4 },
  { x: 25.7, z: 54.4 },
];

// legend: text | {tag, text, bg, fg} | {icon}; sym: the blue second character
const T = (text, bg, fg = '#ffffff') => ({ tag: true, text, bg, fg });
export const LAYOUT = [
  [
    { id: 'esc', legend: T('esc', '#f6c400', '#1a1a1a') },
    ...'1234567890'.split('').map((c) => ({ id: c, legend: c })),
    { id: '-', legend: '–' },
    { id: '+', legend: '+' },
    { id: 'del', legend: T('del', '#e5007d') },
  ],
  [
    { id: '`', legend: '`', sym: '~' },
    { id: '!', legend: '!', sym: '?' },
    { id: '@', legend: '@' },
    { id: '#', legend: '#' },
    { id: '$', legend: '$' },
    { id: '%', legend: '%' },
    { id: '^', legend: '^' },
    { id: '&', legend: '&' },
    { id: '*', legend: '*', sym: '/' },
    { id: '(', legend: '(', sym: '<' },
    { id: ')', legend: ')', sym: '>' },
    { id: '[', legend: '[', sym: '{' },
    { id: ']', legend: ']', sym: '}' },
    { id: '\\', legend: '\\', sym: '|' },
  ],
  [
    { id: 'tab', legend: T('tab', '#5d8fe8', '#10203a') },
    ...'qwertyuiop'.split('').map((c) => ({ id: c, legend: c.toUpperCase() })),
    { id: ';', legend: ';', sym: ':' },
    { id: "'", legend: "'", sym: '"' },
    { id: 'backspace', legend: { icon: 'backspace' } },
  ],
  [
    { id: 'sym', legend: T('sym', '#1d5ea8') },
    { id: 'aa', legend: T('Aa', '#e2702b') },
    ...'asdfghjkl'.split('').map((c) => ({ id: c, legend: c.toUpperCase() })),
    { id: 'up', legend: { icon: 'up' } },
    { id: '_', legend: '_', sym: '=' },
    { id: 'enter', legend: { icon: 'enter' } },
  ],
  [
    { id: 'ctrl', legend: T('ctrl', '#11b4e6', '#06283a') },
    { id: 'alt', legend: T('alt', '#d2d3d5', '#1a1a1a') },
    ...'zxcvbnm'.split('').map((c) => ({ id: c, legend: c.toUpperCase() })),
    { id: '.', legend: '.', sym: ',' },
    { id: 'left', legend: { icon: 'left' } },
    { id: 'down', legend: { icon: 'down' } },
    { id: 'right', legend: { icon: 'right' } },
    { id: 'space', legend: { icon: 'space' } },
  ],
];

export const KEYS = new Map(); // id -> {row, col, x, z}
LAYOUT.forEach((row, r) =>
  row.forEach((k, c) => {
    KEYS.set(k.id, { ...k, row: r, col: c, x: COL_X0 + c * COL_PITCH, z: ROW_Z[r] });
  }),
);

// How a character is typed: {key, mod} with mod '' | 'sym' | 'aa'.
const CHARS = new Map();
for (const row of LAYOUT) {
  for (const k of row) {
    if (typeof k.legend === 'string' && k.id.length === 1) {
      CHARS.set(k.id, { key: k.id, mod: '' });
      if (/[a-z]/.test(k.id)) CHARS.set(k.id.toUpperCase(), { key: k.id, mod: 'aa' });
    }
    if (k.sym) CHARS.set(k.sym, { key: k.id, mod: 'sym' });
  }
}
CHARS.set(' ', { key: 'space', mod: '' });
CHARS.set('-', { key: '-', mod: '' });
const NAMED = {
  enter: 'enter', esc: 'esc', tab: 'tab', backspace: 'backspace', bs: 'backspace',
  up: 'up', down: 'down', left: 'left', right: 'right', del: 'del',
};

// keyFor('a') / keyFor('enter') -> {key, mod} or null when the A164 cannot type it
export function keyFor(ch) {
  if (NAMED[ch]) return { key: NAMED[ch], mod: '' };
  return CHARS.get(ch) ?? null;
}
