#!/usr/bin/env node
// Combine a Vibe Code Wrapped story card with the heptagon token calendar.
//
// Takes a 9:16 card the code-wrapped skill made, removes the "Code clock" bar
// graph, and puts two things in its place:
//   1. the heptagon calendar: 365 days of Claude Code tokens, one side per
//      weekday, one lap per week, centre = a year ago, rim = today
//   2. an hour key: tokens used in each of the 24 hours of the day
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
const blank = () => ({ input: 0, output: 0, cacheCreate: 0, cacheRead: 0 });
const count = (r) => (r ? r.input + r.output + r.cacheCreate + (args['no-cache-reads'] ? 0 : r.cacheRead) : 0);

function fmt(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 1 : 2) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'K';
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
  const daily = {};
  const hourly = Array.from({ length: 24 }, blank);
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
        const add = {
          input: u.input_tokens || 0,
          output: u.output_tokens || 0,
          cacheCreate: u.cache_creation_input_tokens || 0,
          cacheRead: u.cache_read_input_tokens || 0,
        };
        const d = (daily[dayKey(when)] ||= blank());
        const h = hourly[when.getHours()];
        for (const k of Object.keys(add)) { d[k] += add[k]; h[k] += add[k]; }
      }
    }
  }
  if (!files) {
    throw new Error(`No Claude Code logs found under: ${roots.join(', ')}. Pass --logs <dir> or --sample.`);
  }
  return { sample: false, daily, hourly };
}

function fromFile(file) {
  const obj = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  if (!Array.isArray(obj.hourly) || obj.hourly.length !== 24) {
    throw new Error('That file has no 24-hour breakdown. Make it with: node combine.mjs --export claude-usage.json');
  }
  const pick = (r) => ({
    input: r.inputTokens || 0, output: r.outputTokens || 0,
    cacheCreate: r.cacheCreationTokens || 0, cacheRead: r.cacheReadTokens || 0,
  });
  const daily = {};
  for (const r of obj.daily || []) daily[r.date] = pick(r);
  return { sample: !!obj.sample, daily, hourly: obj.hourly.map(pick) };
}

function fromSample() {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const shape = [9, 8, 5, 3, 1, 1, 1, 2, 3, 4, 5, 5, 8, 8, 8, 7, 6, 8, 10, 9, 12, 9, 12, 10];
  const shapeSum = shape.reduce((a, b) => a + b, 0);
  const daily = {};
  const hourly = Array.from({ length: 24 }, blank);
  window365().forEach((d, i) => {
    const ramp = 0.25 + 0.75 * (i / DAYS);
    const wk = d.getDay() === 0 || d.getDay() === 6 ? 0.45 : 1;
    if (rnd() < 0.22 * (1.4 - ramp)) return;
    const base = Math.pow(rnd(), 2.2) * 9e7 * ramp * wk + 2e5;
    const parts = { input: base * 0.012, output: base * 0.02, cacheCreate: base * 0.07, cacheRead: base * 0.898 };
    daily[dayKey(d)] = parts;
    shape.forEach((w, h) => { for (const k of Object.keys(parts)) hourly[h][k] += parts[k] * w / shapeSum; });
  });
  return { sample: true, daily, hourly };
}

function toExport(u) {
  const out = (r) => ({
    inputTokens: Math.round(r.input), outputTokens: Math.round(r.output),
    cacheCreationTokens: Math.round(r.cacheCreate), cacheReadTokens: Math.round(r.cacheRead),
    totalTokens: Math.round(r.input + r.output + r.cacheCreate + r.cacheRead),
  });
  return {
    generatedAt: new Date().toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    sample: u.sample,
    daily: Object.keys(u.daily).sort().map((date) => ({ date, ...out(u.daily[date]) })),
    hourly: u.hourly.map((r, hour) => ({ hour, ...out(r) })),
  };
}

// ---- drawing ---------------------------------------------------------------

// Paper-tint for an empty day, then the card's one accent from faint to full.
function ramp(t) {
  if (t <= 0) return 'rgba(244,243,238,.07)';
  const a = [122, 52, 34], b = [255, 91, 31], c = [255, 196, 150];
  const mix = (p, q, u) => p.map((v, i) => Math.round(v + (q[i] - v) * u));
  const rgb = t < 0.7 ? mix(a, b, t / 0.7) : mix(b, c, (t - 0.7) / 0.3);
  return `rgb(${rgb.join(',')})`;
}
function scale(values) {
  const nz = values.filter((v) => v > 0).sort((p, q) => p - q);
  const ref = nz.length ? nz[Math.min(nz.length - 1, Math.floor(nz.length * 0.95))] : 1;
  return (v) => (v > 0 ? Math.max(0.05, Math.min(1, Math.sqrt(v / ref))) : 0);
}

function heptagonSvg(u) {
  const dates = window365();
  const vals = dates.map((d) => count(u.daily[dayKey(d)]));
  const t = scale(vals);
  const W = 420, C = W / 2, CY = 218, R0 = 26, RMAX = 178, STEP = (2 * Math.PI) / 7, ROT = -Math.PI / 2;
  const startDow = dates[0].getDay();
  const maxK = Math.floor((DAYS - 1 + startDow) / 7);
  const pitch = (RMAX - R0) / (maxK + 2);
  const v = (i, R) => [C + R * Math.cos(ROT + i * STEP), CY + R * Math.sin(ROT + i * STEP)];
  const pt = (p) => p[0].toFixed(1) + ',' + p[1].toFixed(1);
  let s = `<svg class="hept" viewBox="0 0 ${W} ${W}" width="${W}" height="${W}" role="img" aria-label="Heptagon calendar of daily token use">`;
  dates.forEach((d, i) => {
    const k = Math.floor((i + startDow) / 7), w = d.getDay();
    const p = k + w / 7, q = p + 1 / 7, th = pitch - 0.7;
    const ra = R0 + p * pitch, rb = R0 + q * pitch;
    s += `<polygon points="${[v(w, ra), v(w + 1, rb), v(w + 1, rb + th), v(w, ra + th)].map(pt).join(' ')}" fill="${ramp(t(vals[i]))}"/>`;
  });
  for (let i = 0; i < 7; i++) {
    s += `<line x1="${pt(v(i, R0 - 4)).replace(',', '" y1="')}" x2="${pt(v(i, RMAX + 2)).replace(',', '" y2="')}" stroke="#0d1f46" stroke-width="2"/>`;
  }
  const centre = [];
  for (let i = 0; i < 7; i++) centre.push(pt(v(i, R0 - 8)));
  s += `<polygon points="${centre.join(' ')}" fill="none" stroke="rgba(244,243,238,.4)" stroke-width="1.2"/>`;
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const today = dates[DAYS - 1].getDay();
  const ap = (RMAX + 2) * Math.cos(STEP / 2) + 20;
  names.forEach((n, f) => {
    const a = ROT + (f + 0.5) * STEP;
    s += `<text x="${(C + ap * Math.cos(a)).toFixed(1)}" y="${(CY + ap * Math.sin(a)).toFixed(1)}" text-anchor="middle" dominant-baseline="central" class="${f === today ? 'd now' : 'd'}">${n}</text>`;
  });
  return s + '</svg>';
}

function tileHtml(u) {
  const hours = u.hourly.map(count);
  const total = hours.reduce((a, b) => a + b, 0);
  const peak = hours.indexOf(Math.max(...hours));
  const t = scale(hours);
  let key = '';
  for (let h = 0; h < 24; h++) {
    key += `<div class="hk${h === peak && total ? ' pk' : ''}"><span class="h">${hourLabel(h)}</span><i style="background:${ramp(t(hours[h]))}"></i><span class="v">${fmt(hours[h])}</span></div>`;
  }
  const right = u.sample
    ? 'Sample data'
    : total ? `Peak ${hourLabel(peak)}m &middot; ${fmt(hours[peak])}` : 'No usage found';
  return `<div class="tile sect tokens">
      <div class="cap">Token calendar<b>${right}</b></div>
      <div class="tk">
        <div class="cal">
          ${heptagonSvg(u)}
        </div>
        <div class="keywrap">
          <div class="kcap">Tokens by hour of day</div>
          <div class="key">${key}</div>
        </div>
      </div>
      <div class="tnote">${fmt(total)} tokens in the last 365 days &middot; side = weekday &middot; lap = week &middot; rim = today</div>
    </div>

    `;
}

// Scoped to .tokens, plus the few trims that make room for a taller tile.
const CSS = `
  /* ---- TOKEN CALENDAR (heptagon-year/combine.mjs) --------------------------
     Replaces the Code clock. The trims below pay for its extra height. */
  .hero{padding:30px 44px 28px}
  .hero .num{font-size:150px}
  .hero .num small{font-size:66px}
  .hero .stats{margin-top:22px;padding-top:20px}
  .era .cell{padding:20px 10px}
  .tokens{padding:28px 44px 24px}
  .tokens .tk{margin-top:10px;display:flex;align-items:center;gap:28px}
  .tokens .cal{flex:0 0 420px;height:420px}
  .tokens .hept{display:block}
  .tokens .hept .d{font-size:19px;fill:var(--p2);font-family:inherit}
  .tokens .hept .d.now{fill:var(--orange2);font-weight:700}
  .tokens .keywrap{flex:1;min-width:0}
  .tokens .kcap{font-size:20px;letter-spacing:.2em;color:var(--p3);font-weight:600;text-transform:uppercase;margin-bottom:10px;white-space:nowrap}
  .tokens .key{display:grid;grid-template-rows:repeat(12,31px);grid-auto-flow:column;grid-template-columns:1fr 1fr;column-gap:26px}
  .tokens .hk{display:flex;align-items:center;gap:10px;font-size:21px;line-height:1;white-space:nowrap}
  .tokens .hk .h{flex:0 0 42px;color:var(--p2)}
  .tokens .hk i{flex:0 0 18px;height:18px;border-radius:4px}
  .tokens .hk .v{flex:1;text-align:right;font-weight:700;font-variant-numeric:tabular-nums}
  .tokens .hk.pk .h,.tokens .hk.pk .v{color:var(--orange2)}
  .tokens .tnote{margin-top:8px;font-size:20px;color:var(--p3);white-space:nowrap}
`;

function combine(cardPath, u) {
  let html = fs.readFileSync(cardPath, 'utf8');
  if (/class="stage\s+feed/.test(html)) {
    throw new Error('That is the 4:5 feed card. It has no room for the calendar. Use the 9:16 index.html.');
  }
  const clock = /<div class="tile sect clock">[\s\S]*?(?=<div class="tile era">)/;
  if (!clock.test(html)) throw new Error('No "Code clock" tile found in that card. Is it a code-wrapped story card?');
  if (!html.includes('</style>')) throw new Error('No <style> block found in that card.');
  html = html.replace(clock, () => tileHtml(u));
  html = html.replace('</style>', () => CSS + '</style>');
  return html;
}

// ---- main ------------------------------------------------------------------

async function main() {
  if (!args.card && !args.export) {
    console.error('Usage: node combine.mjs --card <story card .html> [--out <file>] [--usage <json> | --sample] [--export <json>]');
    process.exit(2);
  }
  const usage = args.sample ? fromSample() : args.usage ? fromFile(String(args.usage)) : await fromLogs();
  if (args.export) {
    fs.writeFileSync(String(args.export), JSON.stringify(toExport(usage), null, 1));
    console.log(`Wrote ${args.export}`);
  }
  if (args.card) {
    const out = String(args.out || 'card-tokens.html');
    fs.writeFileSync(out, combine(String(args.card), usage));
    const days = Object.keys(usage.daily).length;
    console.log(`Wrote ${out} (${days} days with usage${usage.sample ? ', SAMPLE DATA' : ''})`);
  }
}

main().catch((e) => { console.error('Error: ' + e.message); process.exit(1); });
