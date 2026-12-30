// Draws every card in light and dark into cards/, then writes ../README.md, dark.md and light.md.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as simpleIcons from 'simple-icons';

const at = (p) => new URL(p, import.meta.url);
const config = JSON.parse(await readFile(at('config.json'), 'utf8'));

// ---------- helpers ----------

const range = (n) => Array.from({ length: n }, (_, i) => i);
const round = (n) => +n.toFixed(2);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const plural = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

// Seeded random numbers, so the same data always gives the same files.
function random(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * t).toString(16).padStart(2, '0')).join('');

const CHAR = 0.6; // width of a JetBrains Mono letter, in ems
const fit = (s, size, width) => Math.min(size, Math.floor((width / (s.length * CHAR)) * 10) / 10);

function wrap(s, chars, maxLines) {
  const lines = [''];
  for (const word of s.split(' ')) {
    const line = `${lines.at(-1)} ${word}`.trim();
    if (line.length <= chars) lines[lines.length - 1] = line;
    else lines.push(word);
  }
  if (lines.length > maxLines) console.warn(`Text cut to ${maxLines} lines: "${s}"`);
  return lines.slice(0, maxLines);
}

const square = (x, y, size, fill, extra = '') =>
  `<rect x="${round(x)}" y="${round(y)}" width="${size}" height="${size}" rx="${round(size * 0.2)}" fill="${fill}"${extra}/>`;
// Many squares that share a colour, drawn as one shape. Keeps the big grids light.
const squares = (points, size, fill) => {
  const r = round(size * 0.2), s = round(size - 2 * r);
  const d = points.map(([x, y]) => `M${round(x + r)} ${round(y)}h${s}q${r} 0 ${r} ${r}v${s}q0 ${r}-${r} ${r}h-${s}q-${r} 0-${r}-${r}v-${s}q0-${r} ${r}-${r}z`).join('');
  return d && `<path fill="${fill}" d="${d}"/>`;
};
const text = (x, y, size, fill, s, extra = '') => `<text x="${round(x)}" y="${round(y)}" font-size="${size}" fill="${fill}"${extra}>${esc(s)}</text>`;
const BOLD = ' font-weight="700"', END = ' text-anchor="end"', MID = ' text-anchor="middle"';
const anim = (name, delay) => ` class="${name}" style="animation-delay:${round(delay)}s"`;

// ---------- animation: build, hold, clear, repeat ----------

const LOOP = 13, CLEAR = 10.6;
const frames = (name, steps) => `@keyframes ${name}{${steps.map(([t, css]) => `${round((t / LOOP) * 100)}%{${css}}`).join('')}}.${name}{animation:${name} ${LOOP}s linear infinite both}`;
const inOut = (name, hidden, shown, over = shown) => frames(name, [
  [0, hidden], [0.25, over], [0.4, shown], [CLEAR, shown], [CLEAR + 0.35, hidden], [LOOP, hidden]]);
const MOTION = {
  pop: inOut('pop', 'opacity:0;transform:scale(.2)', 'opacity:1;transform:scale(1)', 'opacity:1;transform:scale(1.14)'),
  fade: inOut('fade', 'opacity:0', 'opacity:1'),
  flip: inOut('flip', 'opacity:0;transform:scaleX(0)', 'opacity:1;transform:scaleX(1)', 'opacity:1;transform:scaleX(1.05)'),
  drop: inOut('drop', 'opacity:0;transform:translateY(-70px)', 'opacity:1;transform:translateY(0)', 'opacity:1;transform:translateY(3px)'),
  // The random graph before the name: visible at first, then gone. Hidden at rest.
  noise: frames('noise', [[0, 'opacity:0'], [0.2, 'opacity:1'], [1.5, 'opacity:1'], [1.8, 'opacity:0'], [LOOP, 'opacity:0']]),
  // A soft light passing over the name, twice. Hidden at rest.
  sweep: frames('sweep', [[0, 'opacity:0'], [0.3, 'opacity:.8'], [0.7, 'opacity:0'], [3.6, 'opacity:0'], [3.9, 'opacity:.8'], [4.3, 'opacity:0'], [LOOP, 'opacity:0']]),
  // The branch line. Needs pathLength="1" on the line.
  draw: frames('draw', [[0, 'stroke-dashoffset:1'], [2, 'stroke-dashoffset:0'], [CLEAR + 1, 'stroke-dashoffset:0'], [CLEAR + 1.6, 'stroke-dashoffset:1'], [LOOP, 'stroke-dashoffset:1']]),
  // The rest of the year steps back while the longest streak lights up.
  dim: frames('dim', [[0, 'opacity:1'], [2.6, 'opacity:1'], [3, 'opacity:.6'], [LOOP, 'opacity:.6']]),
};

// ---------- card shell ----------

const fontFile = (w) => readFile(at(`node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${w}-normal.woff2`));
const FONTS = { 400: await fontFile(400), 700: await fontFile(700) };

async function shell(theme, w, h, title, body) {
  const used = { 400: '', 700: '' };
  for (const [, attrs, inner] of body.matchAll(/<text([^>]*)>(.*?)<\/text>/g)) {
    const plain = inner.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[e]);
    used[attrs.includes('font-weight="700"') ? 700 : 400] += plain;
  }
  let css = "text{font-family:'JB',ui-monospace,Menlo,Consolas,monospace;white-space:pre}";
  for (const [weight, chars] of Object.entries(used)) {
    if (!chars) continue;
    const font = await subsetFont(FONTS[weight], [...new Set(chars)].sort().join(''), { targetFormat: 'woff2' });
    css += `@font-face{font-family:'JB';font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format('woff2')}`;
  }
  const motion = Object.entries(MOTION).filter(([name]) => body.includes(`class="${name}"`)).map(([, v]) => v).join('');
  // The drawing itself is the finished card; movement is only added for people who want it.
  css += `@media (prefers-reduced-motion:no-preference){.pop,.flip,.drop{transform-box:fill-box;transform-origin:center}${motion}}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img"><title>${esc(title)}</title><style>${css}</style>`
    + `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="18" fill="${theme.card}" stroke="${theme.border}" stroke-width="2"/>${body}</svg>\n`;
}

const sampleLabel = (t, x, y) => (sample ? text(x, y, 16, t.muted, 'Sample data', END) : '');

// ---------- icons ----------

const LINE = 'fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';
const DRAWN = { // logos that simple-icons doesn't have
  aws: (c) => `<g ${LINE} stroke="${c}"><path d="M7 15.5a4 4 0 0 1-.4-8 5.5 5.5 0 0 1 10.5 1.2A3.5 3.5 0 0 1 17 15.5z"/><path d="M4 18.5c5 3 11 3 16 0M20.4 21l.2-2.8-2.8-.2"/></g>`,
  web: (c) => `<g ${LINE} stroke="${c}"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2c6 6 6 14 0 20M12 2c-6 6-6 14 0 20"/></g>`,
  linkedin: (c) => `<g ${LINE} stroke="${c}"><rect x="2" y="2" width="20" height="20" rx="3"/><path d="M7 10.5V17M7 7v.1M11 17v-6.500M11 13.500c0-4 6-4 6 0V17"/></g>`,
  moon: (c) => `<path fill="${c}" d="M20.500 14.500A9 9 0 0 1 9.500 3.500a9 9 0 1 0 11 11z"/>`,
  sun: (c) => `<g ${LINE} stroke="${c}"><circle cx="12" cy="12" r="4.500" fill="${c}"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.400 1.400M17.600 17.600L19 19M5 19l1.400-1.400M17.600 6.400L19 5"/></g>`,
  code: (c) => `<g ${LINE} stroke="${c}"><path d="M8 6l-6 6 6 6M16 6l6 6-6 6"/></g>`,
};
function icon(slug, x, y, size, color) {
  const si = simpleIcons[`si${slug[0].toUpperCase()}${slug.slice(1)}`];
  if (!si && !DRAWN[slug]) console.warn(`No logo for "${slug}": using a plain code icon`);
  const art = DRAWN[slug]?.(color) ?? (si ? `<path fill="${color}" d="${si.path}"/>` : DRAWN.code(color));
  return `<g transform="translate(${round(x)} ${round(y)}) scale(${round(size / 24)})">${art}</g>`;
}

// ---------- header ----------

const N = 40; // the face is N x N squares

// Returns N*N shades, 0 (darkest) to 6 (lightest), or -1 for background.
async function readFace({ file, crop, outline, dropGreen }) {
  const photo = sharp(await readFile(at(file))).rotate();
  const meta = await photo.metadata();
  const box = crop ?? { x: 0, y: 0, size: Math.min(meta.width, meta.height) };
  const px = await photo.extract({ left: box.x, top: box.y, width: box.size, height: box.size })
    .resize(N, N, { kernel: 'lanczos3' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
  const cell = (i) => px.subarray(i * 3, i * 3 + 3);

  let inside;
  if (outline) {
    // Even-odd test: is the middle of this square inside the traced outline?
    inside = range(N * N).map((i) => {
      const x = box.x + ((i % N) + 0.5) * box.size / N, y = box.y + (Math.floor(i / N) + 0.5) * box.size / N;
      let hit = false;
      outline.forEach(([ax, ay], k) => {
        const [bx, by] = outline.at(k - 1);
        if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) hit = !hit;
      });
      return hit;
    });
  } else {
    // Plain background: spread in from the top and sides over squares that match the top corners.
    const bg = [0, 1, 2].map((c) => (cell(0)[c] + cell(N - 1)[c]) / 2);
    const like = (i) => Math.hypot(...bg.map((v, c) => v - cell(i)[c])) < 48;
    const seen = new Set(range(N).flatMap((k) => [k, k * N, k * N + N - 1]).filter(like));
    for (const i of seen) {
      const x = i % N;
      for (const j of [i - N, i + N, x > 0 ? i - 1 : -1, x < N - 1 ? i + 1 : -1]) if (j >= 0 && j < N * N && like(j)) seen.add(j);
    }
    inside = range(N * N).map((i) => !seen.has(i));
  }

  const lum = range(N * N).map((i) => { const [r, g, b] = cell(i); return 0.3 * r + 0.59 * g + 0.11 * b; });
  if (dropGreen) {
    // Leaves in front of the head: borrow the shade of the next square to the right that isn't green.
    const green = (i) => { const [r, g, b] = cell(i); return g > r * 1.04 && g > b * 1.15; };
    for (let i = N * N - 2; i >= 0; i--) if (green(i) && i % N < N - 1) lum[i] = lum[i + 1];
  }
  // Half even spread, half true brightness: uses all 7 shades without flattening the face.
  const sorted = lum.filter((_, i) => inside[i]).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.02)], hi = sorted[Math.floor(sorted.length * 0.98)];
  return lum.map((v, i) => {
    if (!inside[i]) return -1;
    const rank = sorted.findIndex((s) => s >= v) / sorted.length;
    const linear = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
    return Math.min(6, Math.floor((rank * 0.5 + linear * 0.5) * 7));
  });
}

// 5x7 pixel letters: five columns each, lowest bit at the top.
const PIXELS = Object.fromEntries(`A7E1111117E B7F49494936 C3E41414122 D7F4141221C E7F49494941 F7F09090901 G3E4149497A H7F0808087F
I00417F4100 J2040413F01 K7F08142241 L7F40404040 M7F020C027F N7F0408107F O3E4141413E P7F09090906 Q3E4151215E R7F09192946
S4649494931 T01017F0101 U3F4040403F V1F2040201F W3F4038403F X6314081463 Y0708700807 Z6151494543 03E5149453E 100427F4000
24261514946 32141454B31 41814127F10 52745454539 63C4A494930 70171090503 83649494936 9064949291E -0808080808 .0060600000`
  .split(/\s+/).map((s) => [s[0], s.slice(1).match(/../g).map((h) => parseInt(h, 16))]));

const face = await readFace(config.photo);

function header(t, dark) {
  const L = t.levels;
  // Seven shades from dark to light. In both modes dark hair stays dark and lit skin stays light.
  const stops = dark ? [mix(L[1], L[0], 0.25), L[2], L[3], L[4], mix(L[4], '#FFFFFF', 0.6)] : [mix(L[4], '#000000', 0.5), L[4], L[3], L[2], L[1]];
  const shades = range(7).map((i) => { const p = (i / 6) * 4, k = Math.min(3, Math.floor(p)); return mix(stops[k], stops[k + 1], p - k); });
  const P = 8.6, S = 7.2, FX = 38, FY = 38;
  const cells = face.map((shade, i) => ({ shade, x: i % N, y: Math.floor(i / N) }));
  const xy = ({ x, y }) => [FX + x * P, FY + y * P];
  let out = squares(cells.filter((c) => c.shade < 0).map(xy), S, dark ? mix(L[0], t.card, 0.45) : mix(L[0], t.card, 0.4));
  for (const diagonal of range(2 * N - 1)) {
    const group = cells.filter((c) => c.shade >= 0 && c.x + c.y === diagonal);
    if (group.length) out += `<g${anim('fade', diagonal * 0.028)}>${shades.map((fill, s) => squares(group.filter((c) => c.shade === s).map(xy), S, fill)).join('')}</g>`;
  }

  const name = config.name.toUpperCase().slice(0, 8);
  const X = 436, W = 806, ROWS = 11, cols = name.length * 6 + 3;
  const pitch = Math.min(22, W / cols), size = round(pitch * 0.84), step = 1.5 / cols;
  const allCols = Math.floor((W + pitch - size) / pitch); // the graph always fills the full width
  const lit = new Set([...name].flatMap((ch, i) => (PIXELS[ch] ?? [0, 0, 0, 0, 0]).flatMap((bits, c) =>
    range(7).filter((r) => (bits >> r) & 1).map((r) => `${2 + i * 6 + c},${2 + r}`))));
  const rand = random(7);
  const pos = (c, r) => [X + c * pitch, 38 + r * pitch];
  out += squares(range(allCols).flatMap((c) => range(ROWS).map((r) => pos(c, r))), size, L[0]);
  for (const c of range(allCols)) {
    const busy = range(ROWS).map((r) => ({ r, level: rand() < 0.42 ? 0 : 1 + Math.floor(rand() ** 1.6 * 4) })).filter((q) => q.level);
    out += `<g opacity="0"${anim('noise', c * step)}>${[1, 2, 3, 4].map((l) => squares(busy.filter((q) => q.level === l).map((q) => pos(c, q.r)), size, L[l])).join('')}</g>`;
  }
  const on = [...lit].map((k) => k.split(',').map(Number));
  for (const [c, r] of on) out += square(...pos(c, r), size, dark && (c * 7 + r * 5) % 4 === 0 ? L[4] : L[3], anim('pop', 1.5 + c * step + r * 0.02));
  for (const k of range(cols + ROWS)) {
    const band = on.filter(([c, r]) => c + r === k);
    if (band.length) out += `<g opacity="0"${anim('sweep', 4 + k * 0.035)}>${squares(band.map(([c, r]) => pos(c, r)), size, mix(L[4], '#FFFFFF', dark ? 0.65 : 0.45))}</g>`;
  }
  const base = 38 + ROWS * pitch;
  out += `<g${anim('fade', 1.4)}>${text(X, base + 50, fit(config.role, 25, W), t.text, config.role, BOLD)}</g>`;
  out += `<g${anim('fade', 1.7)}>${square(X, base + 73, 14, L[3])}${text(X + 26, base + 87, 21, t.muted, config.location)}</g>`;
  return [1280, 420, `${config.fullName}, ${config.role}, ${config.location}`, out];
}

// ---------- about ----------

function about(t) {
  const L = t.levels, GAP = 52, TOP = 112, X = 54;
  const list = config.about, last = TOP + (list.length - 1) * GAP;
  let out = text(40, 58, 22, t.muted, '$ git log --graph');
  out += `<path d="M${X} ${TOP}V${last}" stroke="${L[2]}" stroke-width="4" pathLength="1" stroke-dasharray="1" stroke-dashoffset="0"${anim('draw', 0.2)}/>`;
  list.forEach(({ message, date }, i) => {
    const y = TOP + i * GAP, delay = 0.2 + (i / Math.max(1, list.length - 1)) * 2;
    const hash = createHash('sha1').update(message + date).digest('hex').slice(0, 7);
    const x = i === 0 ? 432 : 204, size = fit(message, 21, 1085 - x);
    out += square(X - 11, y - 11, 22, i === 0 ? L[3] : L[2], anim('pop', delay));
    out += `<g${anim('fade', delay + 0.1)}>${text(90, y + 7, 21, t.muted, hash)}`
      + (i === 0 ? text(204, y + 7, 21, L[3], '(HEAD -> main)', BOLD) : '')
      + text(x, y + 7, size, t.text, message) + text(1240, y + 7, 19, t.muted, date, END) + '</g>';
  });
  return [1280, last + 48, `About: ${list.map((a) => `${a.message} (${a.date})`).join('; ')}`, out];
}

// ---------- stack ----------

function stack(t) {
  const L = t.levels, S = 136, P = 152;
  const list = config.stack.slice(0, 16);
  let out = text(40, 58, 22, t.muted, '$ ls stack/');
  list.forEach(({ name, icon: slug }, i) => {
    const x = 40 + (i % 8) * P, y = 86 + Math.floor(i / 8) * P;
    out += `<g${anim('flip', i * 0.12)}><rect x="${x}" y="${y}" width="${S}" height="${S}" rx="16" fill="${L[0]}"/>`
      + icon(slug, x + 42, y + 26, 52, t === config.colors.dark ? L[4] : L[3]) + text(x + S / 2, y + 111, fit(name, 18, 122), t.text, name, MID) + '</g>';
  });
  return [1280, 86 + Math.ceil(list.length / 8) * P + 24, `Stack: ${list.map((s) => s.name).join(', ')}`, out];
}

// ---------- stats ----------

const STATS = [['commits', 'Commits'], ['prs', 'PRs'], ['issues', 'Issues'], ['stars', 'Stars'], ['repos', 'Repos']];

function stats(t) {
  const L = t.levels, ROWS = 11, P = 21, S = 18, FLOOR = 352;
  const max = Math.max(...STATS.map(([key]) => data.stats[key]), 1);
  let out = text(40, 58, 22, t.muted, '$ git stats') + sampleLabel(t, 590, 57);
  STATS.forEach(([key, label], i) => {
    const value = data.stats[key], x = 44 + i * 113, mid = x + 1.5 * P + 12;
    const height = value ? Math.max(1, Math.round((Math.log10(value + 1) / Math.log10(max + 1)) * ROWS)) : 0;
    const left = mid - (3 * P - (P - S)) / 2;
    out += squares(range(3).map((c) => [left + c * P, FLOOR - S]), S, L[0]);
    for (const r of range(height)) for (const c of range(3)) {
      const shade = 1 + Math.min(3, Math.floor((r / ROWS) * 4));
      out += square(left + c * P, FLOOR - S - r * P, S, L[shade], anim('drop', i * 0.18 + r * 0.11 + c * 0.03));
    }
    const top = FLOOR - Math.max(1, height) * P - 10;
    out += `<g${anim('fade', i * 0.18 + height * 0.11 + 0.2)}>${text(mid, top, 23, t.text, value.toLocaleString('en-US'), BOLD + MID)}</g>`;
    out += text(mid, FLOOR + 34, 18, t.muted, label, MID);
  });
  return [630, 420, `${sample ? 'Sample data. ' : ''}${STATS.map(([key, label]) => `${label}: ${data.stats[key]}`).join(', ')}`, out];
}

// ---------- languages ----------

// Whole percentages that add up to exactly 100.
function percentages(languages) {
  const total = languages.reduce((sum, l) => sum + l.size, 0);
  if (!total) return [];
  const top = languages.slice(0, 5).filter((l) => l.size / total >= 0.01);
  const rest = total - top.reduce((sum, l) => sum + l.size, 0);
  const list = [...top, ...(rest ? [{ name: 'Other', size: rest }] : [])].map((l) => ({ name: l.name, exact: (l.size / total) * 100 }));
  list.forEach((l) => { l.pct = Math.floor(l.exact); });
  const missing = 100 - list.reduce((sum, l) => sum + l.pct, 0);
  [...list].sort((a, b) => (b.exact % 1) - (a.exact % 1)).slice(0, missing).forEach((l) => { l.pct++; });
  return list.filter((l) => l.pct);
}

function languages(t) {
  const L = t.levels, P = 29, S = 25;
  const list = percentages(data.languages);
  const colors = [L[3], L[4], L[2], L[1], mix(t.muted, t.card, 0.35)];
  const color = (l, i) => (l.name === 'Other' ? mix(t.muted, t.card, 0.65) : colors[i]);
  const order = list.flatMap((l, i) => Array(l.pct).fill(color(l, i)));
  let out = text(40, 58, 22, t.muted, '$ languages') + sampleLabel(t, 590, 57);
  out += squares(range(100).map((i) => [40 + (i % 10) * P, 92 + Math.floor(i / 10) * P]), S, L[0]);
  order.forEach((fill, i) => { out += square(40 + (i % 10) * P, 92 + Math.floor(i / 10) * P, S, fill, anim('pop', i * 0.024)); });
  list.forEach((l, i) => {
    const y = 112 + i * 44;
    out += `<g${anim('fade', 0.3 + i * 0.35)}>${square(362, y - 15, 18, color(l, i))}${text(392, y, fit(l.name, 19, 140), t.text, l.name)}${text(590, y, 19, t.muted, `${l.pct}%`, END)}</g>`;
  });
  if (!list.length) out += text(362, 112, 19, t.muted, 'No code yet');
  out += text(362, 92 + 9 * P + 19, 16, t.muted, '1 square = 1%');
  return [630, 420, `${sample ? 'Sample data. ' : ''}Languages: ${list.map((l) => `${l.name} ${l.pct}%`).join(', ') || 'none yet'}`, out];
}

// ---------- streak ----------

const day = (iso) => new Date(`${iso}T00:00:00Z`);
const nice = (iso) => day(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const span = (days) => (days.length === 0 ? 'No active days yet' : days.length === 1 ? nice(days[0].date) : `${nice(days[0].date)} - ${nice(days.at(-1).date)}`);

function streaks(calendar) {
  let run = [], longest = [];
  for (const d of calendar) {
    run = d.count ? [...run, d] : [];
    if (run.length > longest.length) longest = run;
  }
  // A quiet today doesn't end a streak: the day isn't over yet.
  let end = calendar.length;
  if (end && !calendar[end - 1].count) end--;
  let start = end;
  while (start > 0 && calendar[start - 1].count) start--;
  return { longest, current: calendar.slice(start, end), total: calendar.reduce((sum, d) => sum + d.count, 0) };
}

function streak(t) {
  const L = t.levels, P = 16, S = 13, X = 92, Y = 116;
  const { longest, current, total } = streaks(data.calendar);
  const offset = day(data.calendar[0].date).getUTCDay();
  const cells = data.calendar.map((d, i) => ({ ...d, c: Math.floor((i + offset) / 7), r: (i + offset) % 7 }));
  const inLongest = new Set(longest.map((d) => d.date));
  const pos = (d) => [X + d.c * P, Y + d.r * P];
  const weeks = range(cells.at(-1).c + 1);

  let out = text(40, 58, 22, t.muted, '$ git log --since="1 year ago"') + sampleLabel(t, 1240, 57);
  ['Mon', 'Wed', 'Fri'].forEach((name, i) => { out += text(40, Y + (i * 2 + 1) * P + 12, 15, t.muted, name); });
  let lastLabel = -4;
  weeks.forEach((c) => {
    const first = cells.find((d) => d.c === c && d.date.endsWith('-01'));
    if (first && c - lastLabel >= 3 && c < weeks.length - 1) {
      out += text(X + c * P, Y - 12, 15, t.muted, day(first.date).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }));
      lastLabel = c;
    }
  });
  const graph = (days, delay) => days.length ? `<g${anim('fade', delay)}>${L.map((fill, l) => squares(days.filter((d) => d.level === l).map(pos), S, fill)).join('')}</g>` : '';
  out += `<g opacity=".6" class="dim">${weeks.map((c) => graph(cells.filter((d) => d.c === c && !inLongest.has(d.date)), c * 0.04)).join('')}</g>`;
  out += weeks.map((c) => graph(cells.filter((d) => d.c === c && inLongest.has(d.date)), c * 0.04)).join('');
  // Rings go on one day at a time, so the squares keep their real shade underneath.
  const step = Math.min(0.12, 2 / Math.max(1, longest.length));
  cells.filter((d) => inLongest.has(d.date)).forEach((d, i) => {
    const [x, y] = pos(d);
    out += `<rect x="${x - 0.5}" y="${y - 0.5}" width="14" height="14" rx="3" fill="none" stroke="${t.text}" stroke-width="2"${anim('pop', 2.8 + i * step)}/>`;
  });
  out += `<rect x="${X}" y="${Y + 7 * P + 17}" width="13" height="13" rx="3" fill="none" stroke="${t.text}" stroke-width="2"/>${text(X + 24, Y + 7 * P + 29, 16, t.muted, 'Longest streak')}`;

  [[total.toLocaleString('en-US'), 'contributions', data.calendar.length ? `${nice(data.calendar[0].date)} - ${nice(data.calendar.at(-1).date)}` : ''],
    [plural(current.length, 'day'), 'current streak', current.length ? span(current) : 'Starts with the next commit'],
    [plural(longest.length, 'day'), 'longest streak', span(longest)]].forEach(([value, label, dates], i) => {
    const y = 106 + i * 68, x = 974;
    out += `<g${anim('fade', 0.5 + i * 0.4)}>${text(x, y, 25, t.text, value, BOLD)}${text(x + (value.length + 0.7) * 25 * CHAR, y, 17, t.muted, label)}${text(x, y + 25, 15, t.muted, dates)}</g>`;
  });
  return [1280, 300, `${sample ? 'Sample data. ' : ''}${plural(total, 'contribution')} in the last year. Current streak: ${plural(current.length, 'day')}. Longest streak: ${plural(longest.length, 'day')} (${span(longest)}).`, out];
}

// ---------- projects, links, footer ----------

function projectsHeading(t) {
  const rand = random(21);
  let out = text(40, 53, 22, t.muted, '$ ls projects/');
  for (const c of range(44)) out += square(1240 - (44 - c) * 20 + 4, 37, 16, t.levels[Math.floor(rand() * 5)], anim('pop', c * 0.04));
  return [1280, 90, 'Projects', out];
}

const LANGUAGE_SHADE = { JavaScript: 3, TypeScript: 2, Java: 4 };

function project(p, t) {
  const L = t.levels;
  let out = `<g${anim('fade', 0)}>${square(40, 38, 22, L[3])}${text(76, 57, fit(p.name, 25, 510), t.text, p.name, BOLD)}</g>`;
  wrap(p.description, 48, 3).forEach((line, i) => { out += `<g${anim('fade', 0.3 + i * 0.2)}>${text(40, 102 + i * 28, 18.5, t.muted, line)}</g>`; });
  out += `<g${anim('fade', 0.9)}><circle cx="48" cy="207" r="8" fill="${L[LANGUAGE_SHADE[p.language] ?? 3]}"/>${text(66, 213, 17, t.text, p.language)}</g>`;
  let right = 590;
  [...p.tags].slice(0, 3).reverse().forEach((tag, i, all) => {
    const w = round(tag.length * 16 * CHAR + 24);
    right -= w;
    out += `<g${anim('pop', 1 + (all.length - i) * 0.18)}><rect x="${round(right)}" y="190" width="${w}" height="34" rx="8" fill="${L[0]}"/>${text(right + w / 2, 212, 16, t.text, tag, MID)}</g>`;
    right -= 10;
  });
  return [630, 250, `${p.name}: ${p.description} ${p.language}. ${p.tags.join(', ')}.`, out];
}

function link(l, t) {
  const L = t.levels, w = 34 + 16 + l.name.length * 22 * CHAR, x = (300 - w) / 2;
  const out = `<g${anim('pop', 0)}>${icon(l.icon, x, 25, 34, t === config.colors.dark ? L[4] : L[3])}</g><g${anim('fade', 0.3)}>${text(x + 50, 50, 22, t.text, l.name, BOLD)}</g>`;
  return [300, 84, l.name, out];
}

// A README can't run a real toggle, so these small buttons link to dark.md and light.md. They don't move.
function themeButton(name, slug, t) {
  const L = t.levels;
  return [200, 68, `View in ${name.toLowerCase()} mode`,
    icon(slug, 34, 19, 30, t === config.colors.dark ? L[4] : L[3]) + text(80, 43, 26, t.text, name, BOLD)];
}

function footer(t) {
  const L = t.levels, COUNT = 60, P = 20;
  let out = text(40, 58, 22, t.text, '$ git push origin main');
  out += squares(range(COUNT).map((i) => [40 + i * P, 84]), 17, L[0]);
  for (const i of range(COUNT)) out += square(40 + i * P, 84, 17, L[1 + Math.floor((i / COUNT) * 4)], anim('pop', 0.3 + i * 0.04));
  out += `<g${anim('fade', 3)}>${text(40, 142, 22, t.muted, 'Everything up-to-date')}</g>`;
  return [1280, 172, 'git push origin main: Everything up-to-date', out];
}

// ---------- data ----------

function sampleData() {
  const rand = random(3), today = new Date();
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 364 - today.getUTCDay()));
  const calendar = [];
  for (let d = start; d <= today; d = new Date(+d + 86_400_000)) {
    const n = calendar.length, level = n >= 200 && n < 223 ? 1 + Math.floor(rand() * 4) : rand() < 0.45 ? 0 : 1 + Math.floor(rand() ** 2 * 4);
    calendar.push({ date: d.toISOString().slice(0, 10), count: level * 2, level });
  }
  return {
    stats: { commits: 480, prs: 24, issues: 9, stars: 12, repos: 16 },
    languages: [['JavaScript', 52], ['TypeScript', 21], ['Java', 14], ['CSS', 8], ['HTML', 5]].map(([name, size]) => ({ name, size })),
    calendar,
  };
}

let data, sample = false;
try {
  data = JSON.parse(await readFile(at('data/github.json'), 'utf8'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
  data = sampleData();
  sample = true;
}

// ---------- write everything ----------

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const block = (html) => `<p align="center">\n${html}\n</p>`;
await mkdir(at('cards/'), { recursive: true });

async function card(name, width, draw, href) {
  let alt;
  for (const mode of ['light', 'dark']) {
    const theme = config.colors[mode];
    const [w, h, title, body] = draw(theme, mode === 'dark');
    alt = title;
    await writeFile(at(`cards/${name}-${mode}.svg`), await shell(theme, w, h, title, body));
  }
  const picture = `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;
  return href ? `<a href="${esc(href)}">${picture}</a>` : picture;
}

const projectCards = [];
for (const p of config.projects) projectCards.push(await card(`project-${slug(p.name)}`, '49%', (t) => project(p, t), p.url));
const linkCards = [];
for (const l of config.links) linkCards.push(await card(`link-${slug(l.name)}`, '23%', (t) => link(l, t), l.url));

const page = (name) => `https://github.com/${config.username}/${config.username}/blob/main/profile/${name}.md`;
const readme = [
  '<!-- Written by profile/render.mjs. Edit profile/config.json instead. -->',
  `<p align="right">\n${[
    await card('button-dark', '92', (t) => themeButton('Dark', 'moon', t), page('dark')),
    await card('button-light', '92', (t) => themeButton('Light', 'sun', t), page('light')),
  ].join('\n')}\n</p>`,
  block(await card('header', '100%', header)),
  block(await card('about', '100%', about)),
  block(await card('stack', '100%', stack)),
  block([await card('stats', '49%', stats), await card('languages', '49%', languages)].join('\n')),
  block(await card('streak', '100%', streak)),
  block(await card('projects', '100%', projectsHeading)),
  ...range(Math.ceil(projectCards.length / 2)).map((i) => block(projectCards.slice(i * 2, i * 2 + 2).join('\n'))),
  block(linkCards.join('\n')),
  block(await card('footer', '100%', footer)),
];
const markdown = readme.join('\n\n') + '\n';
await writeFile(at('../README.md'), markdown);
// The same page with one theme fixed, whatever the visitor's GitHub setting.
for (const mode of ['dark', 'light']) {
  const fixed = markdown.replace(/<picture><source[^>]*><img src="profile\/(cards\/[\w-]+)-light\.svg"([^>]*)><\/picture>/g, `<img src="$1-${mode}.svg"$2>`);
  await writeFile(at(`${mode}.md`), `${fixed}\n<p align="center"><a href="https://github.com/${config.username}">Back to my profile</a></p>\n`);
}
console.log(`Drew the cards with ${sample ? 'sample' : 'real'} data.`);
