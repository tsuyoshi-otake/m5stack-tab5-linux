// vt-shot.mjs OUT.rgba [preset] < bytes
// Debug helper: feed stdin to a Vt, paint the panel picture and write raw RGBA
// (1280x720).  Convert with:
//   ffmpeg -f rawvideo -pix_fmt rgba -s 1280x720 -i OUT.rgba OUT.png
import { readFileSync, writeFileSync } from 'node:fs';
import { Vt, presetPalette } from '../src/vt.js';
import { PanelPainter } from '../src/screen.js';

const [out, preset = 'amber'] = process.argv.slice(2);
const vt = new Vt(80, 22, presetPalette(preset));
let data = readFileSync(0);
// a plain log has bare LF; the tty layer would add the CR
if (!data.includes(0x0d)) data = Buffer.from(data.toString('latin1').replace(/\n/g, '\r\n'), 'latin1');
vt.write(data, 0);
const p = new PanelPainter(vt);
p.paint(0);
writeFileSync(out, Buffer.from(p.pixels.buffer));
console.log(vt.text());
