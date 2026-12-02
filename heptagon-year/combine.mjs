#!/usr/bin/env node
// Combine a Code Wrapped story card with the heptagon token radar.
//
// Takes a 9:16 card the code-wrapped skill made and rebuilds it around one
// drawing, which replaces the "Code clock" bar graph: a heptagon spiral of the
// last 365 days of Claude Code tokens, hour by hour, read like a weather radar.
//   - around the heptagon = time of week. Each side is a weekday, midnight at
//     each corner, 24 hour slices along the side
//   - outward = weeks. Centre is a year ago, the rim is this week
//   - colour = tokens used in that hour, in stepped radar bands with a key
//
// Read-only on your logs. No network, no dependencies. Output is static HTML.
//
//   node combine.mjs --card ../example/index.html --out card-tokens.html
//   node combine.mjs --export claude-usage.json          (just dump the numbers)
//   node combine.mjs --card x.html --usage claude-usage.json --out y.html
//   node combine.mjs --card x.html --sample --out y.html (placeholder numbers)
//
// Flags: --logs <dir>  Claude config dir(s), comma separated (default ~/.claude)
//        --no-cache-reads  leave cache-read tokens out of every count

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const DAYS = 365;
const args = parseArgs(process.argv.slice(2));
const NC = !!args['no-cache-reads'];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) out[k] = true;
    else { out[k] = next; i++; }
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function fmt(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 1 : 2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
  return String(Math.round(n));
}
function hourLabel(h) {
  const n = h % 12 === 0 ? 12 : h % 12;
  return n + (h < 12 ? 'a' : 'p');
}

function window365() {
  const t = new Date();
  const end = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  const dates = [];
  for (let i = 0; i < DAYS; i++) {
    const d = new Date(end);
    d.setDate(end.getDate() - (DAYS - 1 - i));
    dates.push(d);
  }
  return dates;
}

// ---- usage sources ---------------------------------------------------------
// A day is { input, output, cacheCreate, cacheRead, hours[24], hoursNC[24] }.
// hours = every token in that hour. hoursNC = the same without cache reads.

const newDay = () => ({ input: 0, output: 0, cacheCreate: 0, cacheRead: 0, hours: new Array(24).fill(0), hoursNC: new Array(24).fill(0) });
const hoursOf = (day) => (day ? (NC ? day.hoursNC : day.hours) : null);

function* walk(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && e.name.endsWith('.jsonl')) yield p;
  }
}

async function fromLogs() {
  const roots = args.logs
    ? String(args.logs).split(',')
    : process.env.CLAUDE_CONFIG_DIR
      ? process.env.CLAUDE_CONFIG_DIR.split(',')
      : [path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.config', 'claude')];
  const days = {};
  const seen = new Set();
  const first = window365()[0].getTime();
  let files = 0;
  for (const root of roots) {
    for (const file of walk(path.join(root.trim(), 'projects'))) {
      files++;
      const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
      for await (const line of rl) {
        if (!line.includes('"usage"')) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const m = row.message;
        const u = m && m.usage;
        if (!u || !row.timestamp || m.model === '<synthetic>') continue;
        // The same API response is logged once per content block. Count it once.
        if (m.id && row.requestId) {
          const id = m.id + ':' + row.requestId;
          if (seen.has(id)) continue;
          seen.add(id);
        }
        const when = new Date(row.timestamp);
        if (Number.isNaN(when.getTime()) || when.getTime() < first) continue;
        const d = (days[dayKey(when)] ||= newDay());
        const i = u.input_tokens || 0, o = u.output_tokens || 0;
        const cc = u.cache_creation_input_tokens || 0, cr = u.cache_read_input_tokens || 0;
        d.input += i; d.output += o; d.cacheCreate += cc; d.cacheRead += cr;
        d.hours[when.getHours()] += i + o + cc + cr;
        d.hoursNC[when.getHours()] += i + o + cc;
      }
    }
  }
  if (!files) {
    throw new Error(`No Claude Code logs found under: ${roots.join(', ')}. Pass --logs <dir> or --sample.`);
  }
  return { sample: false, days };
}

function fromFile(file) {
  const obj = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  const list = Array.isArray(obj.daily) ? obj.daily : [];
  if (!list.length || !Array.isArray(list[0].hourly)) {
    throw new Error('That file has no hour-by-hour numbers. Make it with: node combine.mjs --export claude-usage.json');
  }
  const days = {};
  for (const r of list) {
    const d = newDay();
    d.input = r.inputTokens || 0; d.output = r.outputTokens || 0;
    d.cacheCreate = r.cacheCreationTokens || 0; d.cacheRead = r.cacheReadTokens || 0;
    for (let h = 0; h < 24; h++) {
      d.hours[h] = (r.hourly && r.hourly[h]) || 0;
      d.hoursNC[h] = (r.hourlyNoCacheRead && r.hourlyNoCacheRead[h]) || 0;
    }
    days[r.date] = d;
  }
  return { sample: !!obj.sample, days };
}

function fromSample() {
  let seed = 11;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const shape = [9, 8, 5, 3, 1, 1, 1, 2, 3, 4, 5, 5, 8, 8, 8, 7, 6, 8, 10, 9, 12, 9, 12, 10];
  const shapeSum = shape.reduce((a, b) => a + b, 0);
  const pickHour = () => { let x = rnd() * shapeSum; for (let h = 0; h < 24; h++) { x -= shape[h]; if (x <= 0) return h; } return 23; };
  const days = {};
  window365().forEach((date, i) => {
    const grow = 0.25 + 0.75 * (i / DAYS);
    const wk = date.getDay() === 0 || date.getDay() === 6 ? 0.5 : 1;
    if (rnd() < 0.2 * (1.4 - grow)) return;
    const d = newDay();
    const sessions = 1 + Math.floor(rnd() * 3 * grow + 0.4);
    for (let s = 0; s < sessions; s++) {
      const start = pickHour(), len = 1 + Math.floor(rnd() * 5);
      const heat = Math.pow(rnd(), 1.8) * 2.6e7 * grow * wk + 1.5e5;
      for (let j = 0; j < len; j++) {
        const h = start + j;
        if (h > 23) break;
        const v = heat * (0.45 + rnd() * 0.9) * Math.sin(((j + 0.5) / len) * Math.PI);
        d.hours[h] += v; d.hoursNC[h] += v * 0.1;
        d.input += v * 0.012; d.output += v * 0.02; d.cacheCreate += v * 0.068; d.cacheRead += v * 0.9;
      }
    }
    days[dayKey(date)] = d;
  });
  return { sample: true, days };
}

function toExport(u) {
  const R = Math.round;
  return {
    generatedAt: new Date().toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    sample: u.sample,
    daily: Object.keys(u.days).sort().map((date) => {
      const d = u.days[date];
      return {
        date,
        inputTokens: R(d.input), outputTokens: R(d.output),
        cacheCreationTokens: R(d.cacheCreate), cacheReadTokens: R(d.cacheRead),
        totalTokens: R(d.input + d.output + d.cacheCreate + d.cacheRead),
        hourly: d.hours.map(R), hourlyNoCacheRead: d.hoursNC.map(R),
      };
    }),
  };
}

// ---- drawing ---------------------------------------------------------------

// Stepped bands, light rain to severe, the way a weather radar is keyed.
const BANDS = ['#2bd4c4', '#4fe06a', '#f4e22a', '#ff9a1f', '#ff3b30', '#ff5fe0'];

function nice(x) {
  if (x <= 0) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const f = x / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
// Lower bound of each band. Band 0 starts at anything above zero.
function thresholds(max) {
  const out = [0];
  for (const frac of [0.03, 0.1, 0.25, 0.5, 0.8]) {
    let v = nice(max * frac);
    if (v <= out[out.length - 1]) v = out[out.length - 1] * 2 || 1;
    out.push(v);
  }
  return out;
}
const bandOf = (v, th) => { let b = 0; for (let i = 1; i < th.length; i++) if (v >= th[i]) b = i; return b; };

function radar(u) {
  const dates = window365();
  const W = 1080, H = 960, CX = 540, CY = 474;
  const R0 = 92, RMAX = 430, STEP = (2 * Math.PI) / 7, ROT = -Math.PI / 2;
  const startDow = dates[0].getDay();
  const maxK = Math.floor((DAYS - 1 + startDow) / 7);
  const pitch = (RMAX - R0) / (maxK + 2);
  const th = pitch - 0.9;
  const vx = (i, R) => [CX + R * Math.cos(ROT + i * STEP), CY + R * Math.sin(ROT + i * STEP)];
  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const pt = (p) => p[0].toFixed(1) + ',' + p[1].toFixed(1);
  const f1 = (n) => n.toFixed(1);
  // Point on the spiral for week k, weekday w, day fraction t, pushed out by `out`.
  const at = (k, w, t, out) => lerp(vx(w, R0 + (k + w / 7) * pitch + out), vx(w + 1, R0 + (k + (w + 1) / 7) * pitch + out), t);

  let total = 0, max = 0, peak = null;
  dates.forEach((d) => {
    const hrs = hoursOf(u.days[dayKey(d)]);
    if (!hrs) return;
    hrs.forEach((v, h) => { total += v; if (v > max) { max = v; peak = { d, h, v }; } });
  });
  const ths = thresholds(max || 1);

  let s = `<svg class="dial" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Heptagon radar of Claude Code tokens for every hour of the last 365 days">`;
  s += '<defs><radialGradient id="dglow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#2bd4c4" stop-opacity=".16"/><stop offset="70%" stop-color="#2bd4c4" stop-opacity=".05"/><stop offset="100%" stop-color="#2bd4c4" stop-opacity="0"/></radialGradient>';
  s += '<filter id="bloom" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="7"/></filter></defs>';
  s += `<circle cx="${CX}" cy="${CY}" r="470" fill="url(#dglow)"/>`;

  // The scope: one faint plate under everything, so quiet hours still read as time.
  const plate = [];
  for (let i = 0; i < 7; i++) plate.push(pt(vx(i, RMAX + 2)));
  s += `<polygon points="${plate.join(' ')}" class="plate"/>`;

  // One path per band keeps the file small: every lit hour is a 4-point cell.
  const paths = BANDS.map(() => '');
  dates.forEach((d, i) => {
    const hrs = hoursOf(u.days[dayKey(d)]);
    if (!hrs) return;
    const k = Math.floor((i + startDow) / 7), w = d.getDay();
    for (let h = 0; h < 24; h++) {
      if (!(hrs[h] > 0)) continue;
      const a = h / 24, b = (h + 1) / 24;
      paths[bandOf(hrs[h], ths)] += `M${pt(at(k, w, a, 0))}L${pt(at(k, w, b, 0))}L${pt(at(k, w, b, th))}L${pt(at(k, w, a, th))}Z`;
    }
  });
  s += '<g id="echo">';
  paths.forEach((dp, b) => { if (dp) s += `<path d="${dp}" fill="${BANDS[b]}"/>`; });
  s += '</g><use href="#echo" filter="url(#bloom)" opacity=".55"/>';

  // Range rings every quarter, labelled with the month they fall in.
  for (const frac of [0.25, 0.5, 0.75]) {
    const k = Math.round(maxK * frac);
    const ring = [];
    for (let i = 0; i <= 7; i++) ring.push(pt(vx(i, R0 + (k + i / 7) * pitch)));
    s += `<polyline points="${ring.join(' ')}" class="rr"/>`;
    const when = dates[Math.min(DAYS - 1, Math.max(0, k * 7 - startDow))];
    const p = vx(0, R0 + k * pitch);
    s += `<text x="${f1(p[0] + 8)}" y="${f1(p[1] + 12)}" class="rl">${MONTHS[when.getMonth()]}</text>`;
  }
  // Midnight spokes.
  for (let i = 0; i < 7; i++) {
    const p = vx(i, R0 - 2), q = vx(i, RMAX + 4);
    s += `<line x1="${f1(p[0])}" y1="${f1(p[1])}" x2="${f1(q[0])}" y2="${f1(q[1])}" class="spoke"/>`;
  }
  // The sweep: where "now" is on the scope.
  const now = new Date();
  const nowT = (now.getHours() + now.getMinutes() / 60) / 24;
  const wNow = dates[DAYS - 1].getDay();
  const tip = lerp(vx(wNow, RMAX + 6), vx(wNow + 1, RMAX + 6), nowT);
  const trail = [`${CX},${CY}`];
  for (let j = 0; j <= 12; j++) {
    let t = nowT - (j / 12) * 0.9, w = wNow;
    if (t < 0) { t += 1; w -= 1; }
    trail.push(pt(lerp(vx(w, RMAX + 6), vx(w + 1, RMAX + 6), t)));
  }
  s += `<polygon points="${trail.join(' ')}" class="trail"/>`;
  s += `<line x1="${CX}" y1="${CY}" x2="${f1(tip[0])}" y2="${f1(tip[1])}" class="sweep"/><circle cx="${f1(tip[0])}" cy="${f1(tip[1])}" r="6" class="blip"/>`;

  // Hub: the year's total.
  const hub = [];
  for (let i = 0; i < 7; i++) hub.push(pt(vx(i, R0 - 8)));
  s += `<polygon points="${hub.join(' ')}" class="hub"/>`;
  s += `<text x="${CX}" y="${CY - 5}" class="tot">${fmt(total)}</text><text x="${CX}" y="${CY + 29}" class="totl">TOKENS</text>`;

  // Along each side: hour ticks, then the weekday, both running with the edge.
  const names = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  for (let f = 0; f < 7; f++) {
    const a = vx(f, RMAX + 4), b = vx(f + 1, RMAX + 4);
    const nrm = ROT + (f + 0.5) * STEP;
    const nx = Math.cos(nrm), ny = Math.sin(nrm);
    let rot = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    if (rot > 90 || rot < -90) rot += 180;
    const lab = (t, off, cls, txt) => {
      const p = lerp(a, b, t), x = p[0] + nx * off, y = p[1] + ny * off;
      return `<text x="${f1(x)}" y="${f1(y)}" transform="rotate(${f1(rot)} ${f1(x)} ${f1(y)})" class="${cls}">${txt}</text>`;
    };
    for (const [t, txt] of [[0.25, '6a'], [0.5, '12p'], [0.75, '6p']]) {
      const p = lerp(a, b, t);
      s += `<line x1="${f1(p[0])}" y1="${f1(p[1])}" x2="${f1(p[0] + nx * 7)}" y2="${f1(p[1] + ny * 7)}" class="tick"/>`;
      s += lab(t, 19, 'hl', txt);
    }
    s += lab(0.5, 46, f === wNow ? 'wd now' : 'wd', names[f]);
  }

  // Corners: what it is, and how to read it.
  s += '<text x="64" y="40" class="cn">TOKEN RADAR</text><text x="64" y="70" class="cs">every hour, last 365 days</text>';
  if (u.sample) {
    s += '<text x="1016" y="40" class="cn r acc">SAMPLE DATA</text><text x="1016" y="70" class="cs r">placeholder tokens</text>';
  } else if (peak) {
    s += `<text x="1016" y="40" class="cn r acc">PEAK HOUR</text><text x="1016" y="70" class="cs r">${MONTHS[peak.d.getMonth()]} ${peak.d.getDate()}, ${hourLabel(peak.h)}m &#183; ${fmt(peak.v)}</text>`;
  }
  s += '<text x="64" y="912" class="cs">around = time of week</text><text x="64" y="940" class="cs">corners = midnight</text>';
  s += '<text x="1016" y="912" class="cs r">outward = weeks</text><text x="1016" y="940" class="cs r">rim = this week</text>';
  s += '</svg>';

  // The key: what each colour means in tokens per hour.
  let key = '<div class="kl">Tokens per hour</div><div class="kb">';
  BANDS.forEach((c, b) => {
    const lo = b === 0 ? '1' : fmt(ths[b]);
    key += `<div class="kc"><i style="background:${c}"></i><span>${b === BANDS.length - 1 ? fmt(ths[b]) + '+' : lo}</span></div>`;
  });
  key += '</div>';
  return { svg: s, key };
}

function grab(html, re, what) {
  const m = html.match(re);
  if (!m) throw new Error(`Could not find ${what} in that card. Is it a code-wrapped story card?`);
  return m;
}

function bodyHtml(html, u) {
  const num = grab(html, /<div class="num">([\s\S]*?)<\/div>\s*<div class="stats">/, 'the hero number')[1];
  const lbl = grab(html, /<div class="lbl">([\s\S]*?)<\/div>/, 'the hero label')[1];
  const stats = [...html.matchAll(/<div class="n">([\s\S]*?)<\/div><div class="k">([\s\S]*?)<\/div>/g)].slice(0, 3);
  const code = grab(html, /class="code" style="width:(\d+)%"/, 'the docs vs code bar')[1];
  const docs = 100 - Number(code);
  let strip = `<div class="c big"><div class="n">${num}</div><div class="k">${lbl.toLowerCase()}</div></div>`;
  for (const m of stats) strip += `<div class="c"><div class="n">${m[1]}</div><div class="k">${m[2]}</div></div>`;
  const r = radar(u);
  return `<div class="dialwrap">
      ${r.svg}
    </div>

    <div class="rkey">${r.key}</div>

    <div class="strip">${strip}</div>

    <div class="dcs">
      <div class="code" style="width:${code}%">Code <small>${code}%</small></div>
      <div class="docs" style="width:${docs}%">Docs <small>${docs}%</small></div>
    </div>

    `;
}

const CSS = `
  /* ---- TOKEN RADAR (heptagon-year/combine.mjs) -----------------------------
     The radar is the hero. Lines, files, commits and hours move to the strip
     under it, docs vs code becomes a slim bar. The radar bands are the one
     place this card leaves the single-accent rule, on purpose. */
  .stage{background:radial-gradient(120% 60% at 50% 32%,#132a5e 0%,var(--navy1) 55%,var(--navy2) 100%)}
  .dialwrap{margin:0 -64px;height:960px}
  .dial{display:block}
  .dial text{font-family:inherit;text-anchor:middle;dominant-baseline:central;fill:var(--paper)}
  .dial .plate{fill:rgba(244,243,238,.045);stroke:rgba(244,243,238,.28);stroke-width:1.5;stroke-linejoin:round}
  .dial .rr{fill:none;stroke:rgba(244,243,238,.30);stroke-width:1;stroke-dasharray:3 5}
  .dial .rl{font-size:15px;font-weight:600;fill:var(--p2);text-anchor:start;paint-order:stroke;stroke:#0b1c3f;stroke-width:4px}
  .dial .spoke{stroke:rgba(244,243,238,.34);stroke-width:1.2}
  .dial .trail{fill:rgba(244,243,238,.07)}
  .dial .sweep{stroke:var(--paper);stroke-width:2;stroke-linecap:round;opacity:.9}
  .dial .blip{fill:var(--paper)}
  .dial .hub{fill:#0a1a3c;stroke:rgba(244,243,238,.4);stroke-width:1.5}
  .dial .tot{font-size:50px;font-weight:700;letter-spacing:-.02em}
  .dial .totl{font-size:17px;font-weight:600;letter-spacing:.34em;fill:var(--orange2)}
  .dial .tick{stroke:rgba(244,243,238,.45);stroke-width:1.5}
  .dial .hl{font-size:15px;fill:var(--p3);font-weight:600}
  .dial .wd{font-size:21px;font-weight:700;letter-spacing:.2em;fill:var(--p2)}
  .dial .wd.now{fill:var(--orange2)}
  .dial .cn{font-size:22px;font-weight:600;letter-spacing:.3em;fill:var(--p3);text-anchor:start}
  .dial .cs{font-size:20px;fill:var(--p3);text-anchor:start}
  .dial .r{text-anchor:end}
  .dial .acc{fill:var(--orange2)}
  .rkey{display:flex;align-items:center;gap:22px}
  .rkey .kl{font-size:20px;letter-spacing:.24em;color:var(--p3);font-weight:600;text-transform:uppercase;white-space:nowrap}
  .rkey .kb{flex:1;display:grid;grid-template-columns:repeat(6,1fr);gap:4px}
  .rkey .kc i{display:block;height:14px;border-radius:3px}
  .rkey .kc span{display:block;margin-top:6px;font-size:20px;font-weight:700;color:var(--p2);font-variant-numeric:tabular-nums;white-space:nowrap}
  .strip{display:grid;grid-template-columns:1.25fr 1fr 1fr 1fr;align-items:end;border-top:1px solid var(--line);padding-top:16px}
  .strip .c{text-align:center;border-left:1px solid var(--line)}
  .strip .c:first-child{border-left:none;text-align:left}
  .strip .n{font-size:54px;font-weight:700;letter-spacing:-.02em;line-height:1}
  .strip .big .n{font-size:80px;letter-spacing:-.035em}
  .strip .big .n small{font-size:42px;color:var(--orange)}
  .strip .k{font-size:22px;color:var(--p2);margin-top:6px;white-space:nowrap}
  .dcs{display:flex;height:44px;border-radius:12px;overflow:hidden}
  .dcs .code{background:var(--orange);color:var(--black);display:flex;align-items:center;justify-content:center;gap:10px;font-size:24px;font-weight:700}
  .dcs .docs{background:rgba(244,243,238,.16);color:var(--paper);display:flex;align-items:center;justify-content:center;gap:10px;font-size:24px;font-weight:700}
  .dcs small{font-size:18px;font-weight:500;opacity:.8}
  .era{margin-top:0;padding:24px 36px}
  .era .cap{font-size:27px;margin-bottom:16px}
  .era .cell{padding:16px 8px}
`;

function combine(cardPath, u) {
  let html = fs.readFileSync(cardPath, 'utf8');
  if (/class="stage\s+feed/.test(html)) {
    throw new Error('That is the 4:5 feed card. It has no room for the radar. Use the 9:16 index.html.');
  }
  const middle = /<div class="tile hero">[\s\S]*?(?=<div class="tile era">)/;
  if (!middle.test(html)) throw new Error('No hero tile found in that card. Is it a code-wrapped story card?');
  if (!html.includes('</style>')) throw new Error('No <style> block found in that card.');
  const body = bodyHtml(html, u);
  html = html.replace(middle, () => body);
  html = html.replace('</style>', () => CSS + '</style>');
  return html.split('Vibe Code Wrapped').join('Code Wrapped');
}

// ---- main ------------------------------------------------------------------

async function main() {
  if (!args.card && !args.export) {
    console.error('Usage: node combine.mjs --card <story card .html> [--out <file>] [--usage <json> | --sample] [--export <json>]');
    process.exit(2);
  }
  const usage = args.sample ? fromSample() : args.usage ? fromFile(String(args.usage)) : await fromLogs();
  if (args.export) {
    fs.writeFileSync(String(args.export), JSON.stringify(toExport(usage)));
    console.log(`Wrote ${args.export}`);
  }
  if (args.card) {
    const out = String(args.out || 'card-tokens.html');
    fs.writeFileSync(out, combine(String(args.card), usage));
    const days = Object.keys(usage.days).length;
    console.log(`Wrote ${out} (${days} days with usage${usage.sample ? ', SAMPLE DATA' : ''})`);
  }
}

main().catch((e) => { console.error('Error: ' + e.message); process.exit(1); });
