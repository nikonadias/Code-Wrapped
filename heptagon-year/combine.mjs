#!/usr/bin/env node
// Combine a Code Wrapped story card with the heptagon token radar.
//
// Takes a 9:16 card the code-wrapped skill made and rebuilds it around one
// drawing, which replaces the "Code clock" bar graph: the Skeypr week wheel,
// laid out the way the app lays it out, holding the last 365 days of tokens.
//   - one face per weekday, today's face at the bottom
//   - each face splits into an AM half and a PM half
//   - the hub is midnight, the outer edge is noon
//   - every weekday-hour cell shows its token total, in stepped radar colours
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

// The Skeypr week wheel, exactly as the app lays it out (WeekView +
// HeptagonElementBands): one heptagon is one week, one face is one day, today's
// face sits at the bottom. Each face splits at its bisector into an AM half
// (first) and a PM half (second). Radially the hub is midnight and the outer
// edge is noon, so AM hours climb outward and PM hours come back in.
// The last 365 days are folded onto that one week: each cell is every token
// used in that weekday-hour, coloured like a weather radar and labelled.
function radar(u) {
  const dates = window365();
  const W = 1080, H = 960, CX = 540, CY = 474, R = 430, INNER = 0.3, STEP = (2 * Math.PI) / 7;
  const today = dates[DAYS - 1].getDay();
  const ROT = Math.PI / 2 - (today + 0.5) * STEP; // active day's face at the bottom
  const f1 = (n) => n.toFixed(1);
  const radius = (frac) => R * (INNER + (1 - INNER) * frac);
  // Same lerp the app uses: a point at ring radius r, fraction t along day face i.
  const fp = (i, r, t) => {
    const a0 = ROT + i * STEP, a1 = ROT + (i + 1) * STEP;
    const x0 = CX + r * Math.cos(a0), y0 = CY + r * Math.sin(a0);
    return [x0 + (CX + r * Math.cos(a1) - x0) * t, y0 + (CY + r * Math.sin(a1) - y0) * t];
  };
  const pt = (p) => f1(p[0]) + ',' + f1(p[1]);
  const ring = (r) => { const o = []; for (let i = 0; i < 7; i++) o.push(pt(fp(i, r, 0))); return o.join(' '); };
  const hex = (a, b, t) => '#' + [0, 2, 4].map((k) => Math.round(parseInt(a.slice(1 + k, 3 + k), 16) * (1 - t) + parseInt(b.slice(1 + k, 3 + k), 16) * t).toString(16).padStart(2, '0')).join('');

  // Fold the year onto the week: grid[weekday][hour].
  const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
  dates.forEach((d) => {
    const hrs = hoursOf(u.days[dayKey(d)]);
    if (hrs) hrs.forEach((v, h) => { grid[d.getDay()][h] += v; });
  });
  let total = 0, max = 0, peak = null;
  grid.forEach((row, w) => row.forEach((v, h) => { total += v; if (v > max) { max = v; peak = { w, h, v }; } }));
  const ths = thresholds(max || 1);
  const names = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

  let s = `<svg class="dial" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Skeypr week wheel of Claude Code tokens by weekday and hour over the last 365 days">`;
  s += '<defs><radialGradient id="hubf" cx="50%" cy="42%" r="65%"><stop offset="0%" stop-color="#C8C8C8" stop-opacity=".95"/><stop offset="100%" stop-color="#5A5A5A" stop-opacity=".9"/></radialGradient>';
  s += '<filter id="bloom" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="9"/></filter></defs>';

  // The grey stepped rings the wheel starts as, before it colours in.
  for (let i = 0; i < 8; i++) {
    const r = R * (1 - i * ((1 - INNER) / 7));
    s += `<polygon points="${ring(r)}" fill="${i === 7 ? 'url(#hubf)' : hex('#6E6E6E', '#9C9C9C', i / 7)}" class="ringf"/>`;
  }

  // One cell per weekday-hour.
  let cells = '', nums = '';
  for (let w = 0; w < 7; w++) {
    const e0 = fp(w, R, 0), e1 = fp(w, R, 1);
    let rot = (Math.atan2(e1[1] - e0[1], e1[0] - e0[0]) * 180) / Math.PI;
    if (rot > 90 || rot < -90) rot += 180;
    for (let h = 0; h < 24; h++) {
      const v = grid[w][h];
      if (!(v > 0)) continue;
      const am = h < 12;
      const [t0, t1] = am ? [0, 0.5] : [0.5, 1];
      const r1 = radius(am ? h / 12 : (23 - h) / 12), r2 = radius(am ? (h + 1) / 12 : (24 - h) / 12);
      const band = bandOf(v, ths);
      cells += `<polygon points="${[fp(w, r1, t0), fp(w, r2, t0), fp(w, r2, t1), fp(w, r1, t1)].map(pt).join(' ')}" fill="${BANDS[band]}"/>`;
      const c = fp(w, (r1 + r2) / 2, (t0 + t1) / 2);
      nums += `<text x="${f1(c[0])}" y="${f1(c[1])}" transform="rotate(${f1(rot)} ${f1(c[0])} ${f1(c[1])})">${fmt(v)}</text>`;
    }
  }
  s += `<g id="echo" class="cells">${cells}</g><use href="#echo" filter="url(#bloom)" opacity=".35"/>`;

  // Hour rows, then the app's day grid: centre to each corner, and each day's bisector.
  for (let k = 1; k < 12; k++) s += `<polygon points="${ring(radius(k / 12))}" class="row"/>`;
  for (let i = 0; i < 7; i++) {
    const a = fp(i, radius(0), 0), b = fp(i, R, 0), m0 = fp(i, radius(0), 0.5), m1 = fp(i, R, 0.5);
    s += `<line x1="${f1(a[0])}" y1="${f1(a[1])}" x2="${f1(b[0])}" y2="${f1(b[1])}" class="day"/>`;
    s += `<line x1="${f1(m0[0])}" y1="${f1(m0[1])}" x2="${f1(m1[0])}" y2="${f1(m1[1])}" class="half"/>`;
  }
  s += `<g class="nums">${nums}</g>`;

  // Hub: the year's total.
  s += `<text x="${CX}" y="${CY - 6}" class="tot">${fmt(total)}</text><text x="${CX}" y="${CY + 28}" class="totl">TOKENS</text>`;

  // Day labels outside each face, as the app does ("Mon 3"): here, day and its total.
  for (let w = 0; w < 7; w++) {
    const fa = ROT + (w + 0.5) * STEP, ap = R * Math.cos(STEP / 2);
    const lx = CX + (ap + 44) * Math.cos(fa), ly = CY + (ap + 44) * Math.sin(fa);
    const dayTotal = grid[w].reduce((p, q) => p + q, 0);
    s += `<text x="${f1(lx)}" y="${f1(ly - 11)}" class="${w === today ? 'wd now' : 'wd'}">${names[w]}</text>`;
    s += `<text x="${f1(lx)}" y="${f1(ly + 13)}" class="wt">${fmt(dayTotal)}</text>`;
    // AM / PM tags just outside each half.
    const e0 = fp(w, R, 0), e1 = fp(w, R, 1);
    let rot = (Math.atan2(e1[1] - e0[1], e1[0] - e0[0]) * 180) / Math.PI;
    if (rot > 90 || rot < -90) rot += 180;
    for (const [t, txt] of [[0.2, 'AM'], [0.8, 'PM']]) {
      const p = fp(w, R, t), x = p[0] + 15 * Math.cos(fa), y = p[1] + 15 * Math.sin(fa);
      s += `<text x="${f1(x)}" y="${f1(y)}" transform="rotate(${f1(rot)} ${f1(x)} ${f1(y)})" class="hl">${txt}</text>`;
    }
  }

  // Corners: what it is, and how to read it.
  s += '<text x="64" y="40" class="cn">TOKEN WEEK</text><text x="64" y="70" class="cs">last 365 days, by hour</text>';
  if (u.sample) {
    s += '<text x="1016" y="40" class="cn r acc">SAMPLE DATA</text><text x="1016" y="70" class="cs r">placeholder tokens</text>';
  } else if (peak) {
    s += `<text x="1016" y="40" class="cn r acc">PEAK HOUR</text><text x="1016" y="70" class="cs r">${names[peak.w]} ${hourLabel(peak.h)}m &#183; ${fmt(peak.v)}</text>`;
  }
  s += '<text x="64" y="912" class="cs">centre = midnight</text><text x="64" y="940" class="cs">edge = noon</text>';
  s += '<text x="1016" y="912" class="cs r">each side = a day</text><text x="1016" y="940" class="cs r">today at the bottom</text>';
  s += '</svg>';

  // The key: what each colour means in tokens for that hour of the week.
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
  /* ---- TOKEN WEEK (heptagon-year/combine.mjs) ------------------------------
     The Skeypr week wheel is the hero. Lines, files, commits and hours move to the strip
     under it, docs vs code becomes a slim bar. The radar bands are the one
     place this card leaves the single-accent rule, on purpose. */
  .dialwrap{margin:0 -64px;height:960px}
  .dial{display:block}
  .dial text{font-family:inherit;text-anchor:middle;dominant-baseline:central;fill:var(--paper)}
  .dial .ringf{stroke:rgba(0,0,0,.55);stroke-width:1.5;stroke-linejoin:round}
  .dial .cells polygon{opacity:.94}
  .dial .row{fill:none;stroke:rgba(0,0,0,.28);stroke-width:1}
  .dial .day{stroke:rgba(255,255,255,.9);stroke-width:1.6}
  .dial .half{stroke:rgba(255,255,255,.55);stroke-width:1}
  .dial .nums text{font-size:14px;font-weight:700;fill:#0a0a0a}
  .dial .tot{font-size:46px;font-weight:700;letter-spacing:-.02em;fill:#0a0a0a}
  .dial .totl{font-size:16px;font-weight:700;letter-spacing:.3em;fill:#0a0a0a}
  .dial .hl{font-size:14px;fill:var(--p3);font-weight:600;letter-spacing:.1em}
  .dial .wd{font-size:22px;font-weight:700;letter-spacing:.18em;fill:var(--paper)}
  .dial .wd.now{fill:var(--orange2)}
  .dial .wt{font-size:19px;font-weight:600;fill:var(--p2)}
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
