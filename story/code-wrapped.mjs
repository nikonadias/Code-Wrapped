#!/usr/bin/env node
// Code Wrapped: a tap-through story, one fact per screen.
//
// Reads your git history (one repo or a folder of repos) and the local usage
// logs of your AI coding tools, works out the highlights, and writes one
// self-contained HTML story you open on a phone and tap through.
//
//   node story/code-wrapped.mjs                          (this repo, last 365 days)
//   node story/code-wrapped.mjs --repos ~/code --name NIKO
//   node story/code-wrapped.mjs --year 2026 --out wrapped-2026.html
//   node story/code-wrapped.mjs --sample                 (placeholder numbers)
//   node story/code-wrapped.mjs --export stats.json      (numbers only)
//   node story/code-wrapped.mjs --data stats.json        (render from that file)
//
// AI tools read automatically when their logs exist on this machine:
//   Claude Code  ~/.claude/projects/**/*.jsonl          (CLAUDE_CONFIG_DIR)
//   Codex CLI    ~/.codex/sessions, archived_sessions   (CODEX_HOME)
//   Gemini CLI   ~/.gemini/tmp/*/chats/*.json           (GEMINI_DATA_DIR)
// Anything else: export a ccusage-style daily JSON and pass
//   --import "Cursor=cursor-daily.json"
//
// Read-only. Token counts and timestamps only, never message text or file
// contents. No network, no dependencies. Nothing leaves the machine.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DAY = 86400000;
const args = parseArgs(process.argv.slice(2));
const NO_CACHE = !!args['no-cache-reads'];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    const next = argv[i + 1];
    const v = next === undefined || next.startsWith('--') ? true : (i++, next);
    out[k] = k in out ? [].concat(out[k], v) : v;
  }
  return out;
}
const list = (k) => [].concat(args[k] ?? []).flatMap((v) => String(v).split(',')).map((s) => s.trim()).filter(Boolean);
const home = (p) => p.replace(/^~(?=$|[\\/])/, os.homedir());

// ---- small helpers ---------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const niceDate = (d) => `${MON[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
const shortDate = (d) => `${MON[d.getMonth()]} ${d.getDate()}`;
const hourName = (h) => (h % 12 === 0 ? 12 : h % 12) + (h < 12 ? 'am' : 'pm');
const comma = (n) => Math.round(n).toLocaleString('en-US');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// 781234 -> { n: 781, dec: 0, suf: 'K' }. The page counts n up and keeps suf.
function short(v) {
  const steps = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [base, suf] of steps) {
    if (v >= base) {
      const x = v / base;
      const dec = x >= 100 ? 0 : x >= 10 ? 1 : 2;
      return { n: +x.toFixed(dec), dec, suf };
    }
  }
  return { n: Math.round(v), dec: 0, suf: '' };
}
const shortText = (v) => { const s = short(v); return s.n.toFixed(s.dec) + s.suf; };

function human(days) {
  if (days >= 400) return [Math.round(days / 365), 'years'];
  if (days >= 50) return [Math.round(days / 30.4), 'months'];
  if (days >= 14) return [Math.round(days / 7), 'weeks'];
  const d = Math.max(1, Math.round(days));
  return [d, d === 1 ? 'day' : 'days'];
}

// ---- the window ------------------------------------------------------------

function windowOf() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 364);
  if (args['all-time']) return { since: null, until: null, sinceMs: 0, untilMs: Infinity, label: 'All time' };
  if (args.year) {
    const y = Number(args.year);
    return { since: `${y}-01-01`, until: `${y}-12-31`, sinceMs: new Date(y, 0, 1).getTime(), untilMs: new Date(y + 1, 0, 1).getTime(), label: String(y) };
  }
  const since = args.since ? String(args.since) : dayKey(start);
  const until = args.until ? String(args.until) : null;
  return {
    since, until,
    sinceMs: fromKey(since).getTime(),
    untilMs: until ? fromKey(until).getTime() + DAY : Infinity,
    label: until ? null : 'Last 365 days',
  };
}

// ---- git -------------------------------------------------------------------

// Lockfiles, vendored and generated files are not "lines written".
const SKIP = /package-lock\.json|pnpm-lock\.yaml|node_modules\/|\.lock$|\.db$|\.min\.|\.map$|dist\/|build\/|vendor\//;
const LANG = {
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  py: 'Python', swift: 'Swift', kt: 'Kotlin', kts: 'Kotlin', java: 'Java', go: 'Go', rs: 'Rust', rb: 'Ruby', php: 'PHP',
  cs: 'C#', cpp: 'C++', cc: 'C++', hpp: 'C++', h: 'C/C++', c: 'C', dart: 'Dart', vue: 'Vue', svelte: 'Svelte',
  html: 'HTML', css: 'CSS', scss: 'CSS', sass: 'CSS', md: 'Markdown', mdx: 'Markdown', sql: 'SQL',
  sh: 'Shell', bash: 'Shell', zsh: 'Shell', ps1: 'PowerShell', lua: 'Lua', r: 'R', scala: 'Scala', ex: 'Elixir', exs: 'Elixir',
};

function git(repo, a) {
  return execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] });
}

function findRepos(roots) {
  const found = [];
  const walk = (dir, depth) => {
    if (fs.existsSync(path.join(dir, '.git'))) { found.push(dir); return; }
    if (depth >= 4) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      walk(path.join(dir, e.name), depth + 1);
    }
  };
  for (const r of roots) walk(path.resolve(home(r)), 0);
  return found;
}

function authorSet(repos) {
  if (args['all-authors']) return null;
  const set = new Set(list('author').map((s) => s.toLowerCase()));
  if (set.size) return set;
  const tryEmail = (a) => { try { return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().toLowerCase(); } catch { return ''; } };
  const g = tryEmail(['config', '--global', 'user.email']);
  if (g) set.add(g);
  for (const r of repos) { const e = tryEmail(['-C', r, 'config', 'user.email']); if (e) set.add(e); }
  return set.size ? set : null;
}

function readGit(win) {
  const roots = list('repos').concat(list('repo'));
  const repos = findRepos(roots.length ? roots : ['.']);
  if (!repos.length) throw new Error('No git repos found. Pass --repos <folder> or run inside a repo.');
  const authors = authorSet(repos);
  const range = [];
  if (win.since) range.push('--since=' + win.since);
  if (win.until) range.push('--until=' + win.until + ' 23:59:59');
  const seen = new Set(), commits = [], files = new Set(), langs = {};
  let usedRepos = 0;
  for (const repo of repos) {
    let out;
    try { out = git(repo, ['log', '--all', '--no-merges', '--numstat', ...range, '--pretty=format:%x1e%H%x1f%at%x1f%ae']); } catch { continue; }
    let mine = 0;
    for (const rec of out.split('\x1e')) {
      if (!rec.trim()) continue;
      const lines = rec.split('\n');
      const [hash, at, email = ''] = lines[0].split('\x1f');
      if (!hash || seen.has(hash)) continue;
      seen.add(hash);
      if (authors && !authors.has(email.toLowerCase())) continue;
      const c = { t: Number(at) * 1000, add: 0 };
      for (const l of lines.slice(1)) {
        const m = l.split('\t');
        if (m.length < 3) continue;
        let p = m.slice(2).join('\t');
        p = p.replace(/\{[^{}]*? => ([^{}]*?)\}/g, '$1').replace(/^.* => /, '').replace(/\/\//g, '/');
        files.add(repo + '\0' + p);
        if (m[0] === '-' || SKIP.test(p)) continue;
        const n = Number(m[0]) || 0;
        c.add += n;
        const ext = (p.split('.').pop() || '').toLowerCase();
        if (LANG[ext]) langs[LANG[ext]] = (langs[LANG[ext]] || 0) + n;
      }
      commits.push(c);
      mine++;
    }
    if (mine) usedRepos++;
  }
  if (!commits.length) {
    throw new Error(`No commits found${authors ? ' by ' + [...authors].join(', ') : ''} in that window. Try --all-authors, --author <email> or --all-time.`);
  }
  return { commits, files: files.size, langs, repos: usedRepos, authors: authors ? [...authors] : null };
}

function gitStats(g) {
  const cs = g.commits.slice().sort((a, b) => a.t - b.t);
  const hours = new Array(24).fill(0), dows = new Array(7).fill(0), byDay = {};
  let lines = 0, focused = 0, prev = 0;
  for (const c of cs) {
    const d = new Date(c.t);
    hours[d.getHours()]++;
    dows[d.getDay()]++;
    lines += c.add;
    const k = dayKey(d);
    const b = (byDay[k] ||= { commits: 0, lines: 0 });
    b.commits++; b.lines += c.add;
    if (prev && c.t - prev <= 5400 * 1000) focused += c.t - prev;
    prev = c.t;
  }
  const argmax = (a) => a.indexOf(Math.max(...a));
  const favHour = argmax(hours), favDow = argmax(dows);

  // Persona: which part of the day holds the most commits.
  const parts = [
    { name: 'Early Bird', from: 5, to: 11 },
    { name: 'Day Shifter', from: 11, to: 17 },
    { name: 'Sunset Shipper', from: 17, to: 22 },
    { name: 'Night Owl', from: 22, to: 29 },
  ].map((p) => { let n = 0; for (let h = p.from; h < p.to; h++) n += hours[h % 24]; return { ...p, n }; });
  const persona = parts.reduce((a, b) => (b.n > a.n ? b : a));

  // Longest run of consecutive days with a commit.
  const keys = Object.keys(byDay).sort();
  let best = { len: 0 }, run = null;
  for (const k of keys) {
    const t = fromKey(k).getTime();
    if (run && Math.round((t - run.endT) / DAY) === 1) { run.len++; run.endT = t; run.end = k; }
    else run = { len: 1, start: k, end: k, endT: t };
    if (run.len > best.len) best = { ...run };
  }
  let biggest = null;
  for (const k of keys) {
    const b = byDay[k];
    if (!biggest || b.lines > biggest.lines || (b.lines === biggest.lines && b.commits > biggest.commits)) biggest = { date: k, ...b };
  }
  const langTotal = Object.values(g.langs).reduce((a, b) => a + b, 0);
  const langs = Object.entries(g.langs).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([name, n]) => ({ name, lines: n, pct: langTotal ? Math.round((n / langTotal) * 100) : 0 }));

  const first = cs[0].t, last = cs[cs.length - 1].t;
  const spanDays = Math.max(1, Math.round((last - first) / DAY) + 1);
  return {
    commits: cs.length, lines, files: g.files, repos: g.repos, focusedHours: Math.round(focused / 3600000),
    first, last, spanDays, hours, dows, favHour, favDow,
    persona: { name: persona.name, pct: Math.round((persona.n / cs.length) * 100), from: persona.from, to: persona.to % 24 },
    streak: best, biggest, byDay, langs, activeDays: keys.length,
  };
}

// ---- AI tools --------------------------------------------------------------

function* walk(dir, test) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p, test);
    else if (e.isFile() && test(p)) yield p;
  }
}
async function* lines(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const l of rl) yield l;
}
const envDirs = (v) => (v ? v.split(',').map((s) => home(s.trim())).filter(Boolean) : null);

async function claude(add) {
  const roots = envDirs(args['claude-dir']) || envDirs(process.env.CLAUDE_CONFIG_DIR) ||
    [path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.config', 'claude')];
  const seen = new Set();
  for (const root of roots) {
    for (const f of walk(path.join(root, 'projects'), (p) => p.endsWith('.jsonl'))) {
      for await (const l of lines(f)) {
        if (!l.includes('"usage"')) continue;
        let o; try { o = JSON.parse(l); } catch { continue; }
        const m = o.message, u = m && m.usage;
        if (!u || !o.timestamp || m.model === '<synthetic>') continue;
        if (m.id && o.requestId) { const id = m.id + ':' + o.requestId; if (seen.has(id)) continue; seen.add(id); }
        const n = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) + (NO_CACHE ? 0 : u.cache_read_input_tokens || 0);
        add('Claude Code', Date.parse(o.timestamp), n);
      }
    }
  }
}

async function codex(add) {
  const roots = envDirs(args['codex-dir']) || envDirs(process.env.CODEX_HOME) || [path.join(os.homedir(), '.codex')];
  for (const root of roots) {
    for (const sub of ['sessions', 'archived_sessions']) {
      for (const f of walk(path.join(root, sub), (p) => p.endsWith('.jsonl'))) {
        // token_count carries a running session total. Count each step's growth
        // once, so repeated events do not double count.
        let prev = null;
        for await (const l of lines(f)) {
          if (!l.includes('token_count')) continue;
          let o; try { o = JSON.parse(l); } catch { continue; }
          const p = o.payload;
          if (o.type !== 'event_msg' || !p || p.type !== 'token_count' || !p.info) continue;
          const tot = p.info.total_token_usage, last = p.info.last_token_usage;
          const size = (u) => (u ? (u.total_tokens ?? (u.input_tokens || 0) + (u.output_tokens || 0)) - (NO_CACHE ? u.cached_input_tokens || 0 : 0) : 0);
          let n;
          if (tot && Number.isFinite(tot.total_tokens)) {
            const cur = size(tot);
            n = prev === null ? (last ? size(last) : cur) : cur - prev;
            prev = cur;
          } else n = size(last);
          if (n > 0) add('Codex', Date.parse(o.timestamp), n);
        }
      }
    }
  }
}

async function gemini(add) {
  const roots = envDirs(args['gemini-dir']) || envDirs(process.env.GEMINI_DATA_DIR) ||
    [path.join(home(process.env.GEMINI_CLI_HOME || '~/.gemini'), 'tmp')];
  const seen = new Set();
  for (const root of roots) {
    for (const f of walk(root, (p) => /[\\/]chats[\\/][^\\/]+\.jsonl?$/.test(p))) {
      let items = [], meta = {};
      try {
        const text = fs.readFileSync(f, 'utf8');
        if (f.endsWith('.jsonl')) items = text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        else { const o = JSON.parse(text); meta = o; items = Array.isArray(o) ? o : o.messages || []; }
      } catch { continue; }
      for (const m of items) {
        const t = m && m.tokens;
        if (!t) continue;
        const id = (meta.sessionId || f) + ':' + (m.id || m.timestamp);
        if (seen.has(id)) continue;
        seen.add(id);
        let n = t.total ?? (t.input || 0) + (t.output || 0) + (t.thoughts || 0) + (t.tool || 0);
        if (NO_CACHE) n -= t.cached || 0;
        if (n > 0) add('Gemini CLI', Date.parse(m.timestamp || meta.lastUpdated || meta.startTime), n);
      }
    }
  }
}

function imports(add) {
  for (const spec of list('import')) {
    const at = spec.indexOf('=');
    if (at < 1) throw new Error(`--import needs Name=file.json, got "${spec}"`);
    const name = spec.slice(0, at), file = home(spec.slice(at + 1));
    const o = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    for (const r of o.daily || o.data || []) {
      const date = String(r.date || '').slice(0, 10);
      const n = r.totalTokens ?? (r.inputTokens || 0) + (r.outputTokens || 0) + (r.cacheCreationTokens || 0) + (NO_CACHE ? 0 : r.cacheReadTokens || 0);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && n > 0) add(name, null, n, date);
    }
  }
}

async function readAI(win) {
  const tools = {}, hours = new Array(24).fill(0), byDay = {};
  const add = (tool, t, n, date) => {
    if (!(n > 0)) return;
    let d;
    if (t != null) { if (!Number.isFinite(t) || t < win.sinceMs || t >= win.untilMs) return; d = new Date(t); hours[d.getHours()] += n; }
    else { d = fromKey(date); if (d.getTime() < win.sinceMs || d.getTime() >= win.untilMs) return; }
    tools[tool] = (tools[tool] || 0) + n;
    const k = dayKey(d);
    byDay[k] = (byDay[k] || 0) + n;
  };
  if (!args['no-ai']) { await claude(add); await codex(add); await gemini(add); imports(add); }
  return aiStats(tools, hours, byDay);
}

function aiStats(tools, hours, byDay) {
  const total = Object.values(tools).reduce((a, b) => a + b, 0);
  if (!total) return null;
  const list = Object.entries(tools).sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, tokens: n, pct: Math.round((n / total) * 100) }));
  let biggest = null;
  for (const [date, n] of Object.entries(byDay)) if (!biggest || n > biggest.tokens) biggest = { date, tokens: n };
  const timed = hours.reduce((a, b) => a + b, 0);
  return { total, tools: list, hours, favHour: timed ? hours.indexOf(Math.max(...hours)) : null, activeDays: Object.keys(byDay).length, biggest };
}

// ---- sample data -----------------------------------------------------------

function sample(win) {
  let seed = 20261204;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const shape = [6, 4, 2, 1, 0.4, 0.3, 0.5, 1, 2, 3, 4, 4, 5, 6, 6, 5, 5, 6, 8, 9, 12, 10, 9, 8];
  const sum = shape.reduce((a, b) => a + b, 0);
  const pick = () => { let x = rnd() * sum; for (let h = 0; h < 24; h++) { x -= shape[h]; if (x <= 0) return h; } return 23; };
  const end = new Date(); const commits = [];
  const tools = { 'Claude Code': 0, Codex: 0, 'Gemini CLI': 0 }, hours = new Array(24).fill(0), byDay = {};
  for (let i = 0; i < 365; i++) {
    const d = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (364 - i));
    const grow = 0.3 + 0.7 * (i / 365), wk = d.getDay() === 3 ? 1.35 : d.getDay() === 0 ? 0.5 : 1;
    const sprint = i > 230 && i < 262;
    if (!sprint && rnd() < 0.3 * (1.3 - grow)) continue;
    const n = Math.round((1 + rnd() * 9 * grow) * wk);
    for (let j = 0; j < n; j++) {
      const h = pick();
      commits.push({ t: new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, Math.floor(rnd() * 60)).getTime(), add: Math.round(Math.pow(rnd(), 2) * 1400 * grow + 20) });
      const tk = Math.round((rnd() * 2.4e6 + 2e5) * grow);
      const tool = rnd() < 0.8 ? 'Claude Code' : rnd() < 0.7 ? 'Codex' : 'Gemini CLI';
      tools[tool] += tk; hours[h] += tk;
      byDay[dayKey(d)] = (byDay[dayKey(d)] || 0) + tk;
    }
  }
  commits.push({ t: new Date(end.getFullYear(), end.getMonth(), end.getDate() - 110, 21, 40).getTime(), add: 6120 });
  const langs = { TypeScript: 412000, Swift: 168000, Python: 96000, Markdown: 71000, CSS: 34000 };
  return { git: gitStats({ commits, files: 3733, langs, repos: 9 }), ai: aiStats(tools, hours, byDay) };
}

// ---- slides ----------------------------------------------------------------

// Fit a word-hero to the 888px column: the longest word sets the size.
const wordSize = (text, max = 230) => Math.min(max, Math.floor(888 / (0.68 * Math.max(...String(text).split(/\s+/).map((w) => w.length)))));
const count = (v, cls = 'hero') => { const s = typeof v === 'number' ? { n: v, dec: 0, suf: '' } : v; return `<div class="${cls} rv count" data-n="${s.n}" data-dec="${s.dec}" style="--d:250">${s.n.toFixed(s.dec)}${s.suf ? `<small>${s.suf}</small>` : ''}</div>`; };
const intCount = (v, cls = 'hero') => `<div class="${cls} rv count" data-n="${v}" data-dec="0" data-sep="1" style="--d:250">${comma(v)}</div>`;
const word = (text, d = 250, extra = '') => `<div class="hero word rv${extra}" style="--d:${d};font-size:${wordSize(text)}px">${esc(text)}</div>`;

function heptPath(cx, cy, r, rot) {
  const p = [];
  for (let i = 0; i < 7; i++) { const a = rot + (i * 2 * Math.PI) / 7; p.push(`${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`); }
  return p.join(' ');
}

function clockArt(hours, fav) {
  const max = Math.max(...hours) || 1, C = 400;
  let bars = '';
  for (let h = 0; h < 24; h++) {
    const a = ((h + 0.5) / 24) * 2 * Math.PI - Math.PI / 2;
    const r0 = 150, r1 = r0 + 30 + 214 * (hours[h] / max);
    bars += `<line class="bar${h === fav ? ' pk' : ''}" style="--i:${h}" pathLength="1" x1="${(C + r0 * Math.cos(a)).toFixed(1)}" y1="${(C + r0 * Math.sin(a)).toFixed(1)}" x2="${(C + r1 * Math.cos(a)).toFixed(1)}" y2="${(C + r1 * Math.sin(a)).toFixed(1)}"/>`;
  }
  const lab = [[0, '12a'], [6, '6a'], [12, '12p'], [18, '6p']].map(([h, t]) => {
    const a = (h / 24) * 2 * Math.PI - Math.PI / 2, r = 102;
    return `<text x="${(C + r * Math.cos(a)).toFixed(1)}" y="${(C + r * Math.sin(a)).toFixed(1)}">${t}</text>`;
  }).join('');
  return `<svg class="clk" viewBox="0 0 800 800" width="760" height="760" aria-hidden="true">${bars}<g class="lab">${lab}</g>
    <g class="hand" style="--a:${((fav + 0.5) * 15).toFixed(1)}deg"><line x1="400" y1="400" x2="400" y2="214"/><circle cx="400" cy="400" r="14"/></g></svg>`;
}

// The Skeypr week wheel: grey stepped rings, a face per day, day lines.
function wheelArt(dows, fav) {
  const C = 410, R = 330, STEP = (2 * Math.PI) / 7;
  const rot = Math.PI / 2 - (fav + 0.5) * STEP; // favourite day's face at the bottom, like the app
  const v = (i, r) => [C + r * Math.cos(rot + i * STEP), C + r * Math.sin(rot + i * STEP)];
  const f = (p) => p[0].toFixed(1) + ',' + p[1].toFixed(1);
  let s = '';
  for (let i = 0; i < 8; i++) {
    const r = R * (1 - i * (0.7 / 7));
    const g = Math.round(0x6e + (0x9c - 0x6e) * (i / 7)).toString(16);
    s += `<polygon points="${heptPath(C, C, r, rot)}" fill="${i === 7 ? 'url(#hub)' : '#' + g + g + g}" class="ring"/>`;
  }
  s += `<polygon class="face" points="${f([C, C])} ${f(v(fav, R))} ${f(v(fav + 1, R))}"/>`;
  for (let i = 0; i < 7; i++) {
    const m = [(v(i, R)[0] + v(i + 1, R)[0]) / 2, (v(i, R)[1] + v(i + 1, R)[1]) / 2];
    s += `<line class="sp" x1="${C}" y1="${C}" x2="${v(i, R)[0].toFixed(1)}" y2="${v(i, R)[1].toFixed(1)}"/><line class="half" x1="${C}" y1="${C}" x2="${m[0].toFixed(1)}" y2="${m[1].toFixed(1)}"/>`;
  }
  const names = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const ap = R * Math.cos(STEP / 2) + 40;
  names.forEach((n, i) => {
    const a = rot + (i + 0.5) * STEP;
    s += `<text class="${i === fav ? 'dl on' : 'dl'}" x="${(C + ap * Math.cos(a)).toFixed(1)}" y="${(C + ap * Math.sin(a)).toFixed(1)}">${n}</text>`;
  });
  return `<svg class="wheel" viewBox="0 0 820 820" width="800" height="800" aria-hidden="true"><defs><radialGradient id="hub" cx="50%" cy="42%" r="65%"><stop offset="0%" stop-color="#C8C8C8"/><stop offset="100%" stop-color="#5A5A5A"/></radialGradient></defs><g class="spin">${s}</g></svg>`;
}

function dotsArt(n) {
  const shown = Math.min(n, 66);
  let s = '';
  for (let i = 0; i < shown; i++) s += `<i style="--i:${i}"></i>`;
  return `<div class="dots" aria-hidden="true">${s}</div>`;
}

function barsArt(rows, fmt) {
  const top = Math.max(...rows.map((r) => r.v)) || 1;
  return `<div class="rows">${rows.map((r, i) => `<div class="row rv" style="--d:${700 + i * 160}"><div class="rl"><span>${esc(r.name)}</span><b>${fmt(r)}</b></div><div class="track"><div class="fill${i === 0 ? ' top' : ''}" style="--w:${((r.v / top) * 100).toFixed(1)}%;--i:${i}"></div></div></div>`).join('')}</div>`;
}

function skylineArt(byDay, first, last, peakKey) {
  const days = Math.max(1, Math.round((last - first) / DAY) + 1);
  const n = Math.min(days, 96), per = days / n;
  const vals = new Array(n).fill(0);
  let peakIdx = 0;
  for (const [k, b] of Object.entries(byDay)) {
    const i = Math.min(n - 1, Math.floor((fromKey(k).getTime() - new Date(new Date(first).toDateString()).getTime()) / DAY / per));
    if (i >= 0) vals[i] += b.lines;
    if (k === peakKey) peakIdx = i;
  }
  const max = Math.max(...vals) || 1, W = 888, H = 420, bw = W / n;
  let s = '';
  vals.forEach((v, i) => {
    const h = Math.max(4, Math.sqrt(v / max) * H);
    s += `<rect class="${i === peakIdx ? 'pk' : ''}" style="--i:${i}" x="${(i * bw + 1).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${Math.max(2, bw - 3).toFixed(1)}" height="${h.toFixed(1)}" rx="2"/>`;
  });
  return `<svg class="sky" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">${s}</svg>`;
}

function slides(d) {
  const g = d.git, ai = d.ai, out = [];
  const name = d.name ? esc(d.name) : '';
  const first = new Date(g.first), last = new Date(g.last);
  const slide = (bg, body, opts = {}) => {
    let cls = opts.cls || '';
    if (!/outro/.test(cls) && /<div class="art"><\/div>/.test(body)) { body = body.replace(/\s*<div class="art"><\/div>/, ''); cls += ' solo'; }
    out.push({ bg, body, dur: opts.dur ?? 6000, cls: cls.trim() });
  };

  const bits = [`${comma(g.repos)} ${g.repos === 1 ? 'repo' : 'repos'}`];
  if (ai) bits.push(`${ai.tools.length} AI ${ai.tools.length === 1 ? 'tool' : 'tools'}`);
  slide('navy', `
    <div class="lead rv" style="--d:100">${name ? `${name}, here is` : 'Here is'} your year in code</div>
    ${word('Code Wrapped', 350)}
    <div class="sub rv" style="--d:900">${shortDate(first)} to ${niceDate(last)}<br>${bits.join(' &#183; ')}</div>
    <div class="art"></div>
    <div class="hint rv" style="--d:1500">Tap to start</div>`, { cls: 'intro' });

  slide('orange', `
    <div class="lead rv">You wrote</div>
    ${count(short(g.lines))}
    <div class="sub rv" style="--d:1200">lines of code. That is <b>${comma(g.lines / Math.max(1, g.activeDays))}</b> lines on every day you showed up.</div>
    <div class="art"></div>`);

  slide('paper', `
    <div class="lead rv">You shipped</div>
    ${intCount(g.commits)}
    <div class="sub rv" style="--d:1200">commits across <b>${comma(g.files)}</b> files, in about <b>${comma(g.focusedHours)}</b> focused hours.</div>
    <div class="art"></div>`);

  slide('navy', `
    <div class="lead rv">Your favorite time to code is</div>
    <div class="art">${clockArt(g.hours, g.favHour)}</div>
    <div class="hero rv" style="--d:2100">${hourName(g.favHour)}</div>
    <div class="sub rv" style="--d:2400"><b>${comma(g.hours[g.favHour])}</b> commits landed in that hour.</div>`, { dur: 8000, cls: 'g' });

  slide('orange', `
    <div class="lead rv">That makes you</div>
    ${word(g.persona.name, 300)}
    <div class="sub rv" style="--d:1100"><b>${g.persona.pct}%</b> of your commits land between ${hourName(g.persona.from)} and ${hourName(g.persona.to)}.</div>
    <div class="art"></div>`);

  slide('black', `
    <div class="lead rv">Your favorite day to build is</div>
    <div class="art">${wheelArt(g.dows, g.favDow)}</div>
    ${word(DOW[g.favDow], 2200)}
    <div class="sub rv" style="--d:2500"><b>${comma(g.dows[g.favDow])}</b> commits on ${DOW[g.favDow]}s.</div>`, { dur: 8000, cls: 'g' });

  if (g.streak.len >= 2) {
    slide('paper', `
      <div class="lead rv">Your longest streak</div>
      ${count({ n: g.streak.len, dec: 0, suf: '' })}
      <div class="sub rv" style="--d:900">days in a row, ${shortDate(fromKey(g.streak.start))} to ${shortDate(fromKey(g.streak.end))}.</div>
      <div class="art">${dotsArt(g.streak.len)}</div>`, { dur: 7000 });
  }

  if (g.langs.length) {
    const top = g.langs[0];
    slide('navy', `
      <div class="lead rv">You wrote mostly</div>
      ${word(top.name)}
      <div class="art">${barsArt(g.langs.map((l) => ({ name: l.name, v: l.lines, pct: l.pct })), (r) => r.pct + '%')}</div>`, { dur: 7000 });
  }

  if (g.biggest) {
    const b = fromKey(g.biggest.date);
    slide('orange', `
      <div class="lead rv">Your biggest day was</div>
      ${word(shortDate(b))}
      <div class="sub rv" style="--d:900"><b>${comma(g.biggest.lines)}</b> lines across ${comma(g.biggest.commits)} ${g.biggest.commits === 1 ? 'commit' : 'commits'}.</div>
      <div class="art">${skylineArt(g.byDay, g.first, g.last, g.biggest.date)}</div>`, { dur: 7000 });
  }

  if (ai) {
    const novels = ai.total / 130000;
    slide('black', `
      <div class="lead rv">Your AI tools processed</div>
      ${count(short(ai.total))}
      <div class="sub rv" style="--d:1200">tokens${NO_CACHE ? '' : ', cached context included'}. About <b>${comma(novels >= 100 ? Math.round(novels / 100) * 100 : novels)}</b> novels' worth of text.</div>
      <div class="art"></div>`);
    const lead = ai.tools[0];
    slide('paper', `
      <div class="lead rv">Your go-to AI was</div>
      ${word(lead.name)}
      <div class="sub rv" style="--d:900">${ai.tools.length > 1 ? `<b>${lead.pct}%</b> of your tokens.` : 'Every token, all year.'}</div>
      ${ai.tools.length > 1 ? `<div class="art">${barsArt(ai.tools.map((t) => ({ name: t.name, v: t.tokens })), (r) => shortText(r.v))}</div>` : '<div class="art"></div>'}`, { dur: 7000 });
  }

  const [eraN, eraU] = human(g.lines / (4 * 20));
  const [realN, realU] = human(g.spanDays);
  slide('navy', `
    <div class="lead rv">In 2000, two people writing ${shortText(g.lines)} lines by hand would need</div>
    <div class="hero strike rv" style="--d:300">${eraN} <small>${eraU}</small></div>
    <div class="lead rv" style="--d:2000">You did it in</div>
    <div class="hero now rv" style="--d:2300">${realN} <small>${realU}</small></div>
    <div class="art"></div>`, { dur: 8000 });

  const tiles = [
    [shortText(g.lines), 'lines written'],
    [comma(g.commits), 'commits'],
    [hourName(g.favHour), 'favorite hour'],
    [DOW[g.favDow].slice(0, 3), 'favorite day'],
  ];
  if (ai) tiles.push([esc(ai.tools[0].name), 'go-to AI']);
  slide('orange', `
    <div class="lead rv">That's a wrap${name ? ', ' + name : ''}.</div>
    <div class="grid">${tiles.map(([v, k], i) => { const len = String(v).replace(/&[^;]+;/g, 'x').length, wide = len > 6; return `<div class="tile rv${wide ? ' wide' : ''}" style="--d:${400 + i * 150}"><div class="v" style="font-size:${Math.min(120, Math.floor((wide ? 810 : 360) / (0.66 * len)))}px">${v}</div><div class="k">${k}</div></div>`; }).join('')}</div>
    <div class="art"></div>
    <button type="button" class="again rv" style="--d:1200" data-again>Watch again</button>`, { cls: 'outro', dur: 0 });
  return out;
}

function render(d) {
  const tpl = fs.readFileSync(path.join(HERE, 'template.html'), 'utf8');
  const all = slides(d);
  const html = all.map((s, i) => `<section class="slide bg-${s.bg} ${s.cls}" data-dur="${s.dur}" aria-label="Slide ${i + 1} of ${all.length}">
  <div class="brand"><span>Code Wrapped</span><span>${esc(d.label || '')}</span></div>
  ${s.body.trim()}
  ${d.sample ? '<div class="sample">Sample data</div>' : ''}
</section>`).join('\n');
  for (const k of ['<!--SLIDES-->', '__TITLE__']) if (!tpl.includes(k)) throw new Error('template.html is missing ' + k);
  return tpl.replace('__TITLE__', () => esc(d.name ? `Code Wrapped: ${d.name}` : 'Code Wrapped')).replace('<!--SLIDES-->', () => html);
}

// ---- main ------------------------------------------------------------------

async function main() {
  let d;
  if (args.data) {
    d = JSON.parse(fs.readFileSync(home(String(args.data)), 'utf8'));
  } else {
    const win = windowOf();
    let git, ai;
    if (args.sample) ({ git, ai } = sample(win));
    else { git = gitStats(readGit(win)); ai = await readAI(win); }
    d = {
      name: typeof args.name === 'string' ? args.name : '',
      label: win.label || `${shortDate(new Date(git.first))} to ${shortDate(new Date(git.last))}`,
      sample: !!args.sample,
      generatedAt: new Date().toISOString(),
      git, ai,
    };
  }
  if (args.export) {
    fs.writeFileSync(home(String(args.export)), JSON.stringify(d));
    console.log(`Wrote ${args.export}`);
    if (!args.out) return;
  }
  const out = home(String(args.out || 'code-wrapped.html'));
  fs.writeFileSync(out, render(d));
  const tools = d.ai ? d.ai.tools.map((t) => `${t.name} ${shortText(t.tokens)}`).join(', ') : 'no AI logs found';
  console.log(`Wrote ${out}: ${comma(d.git.commits)} commits in ${d.git.repos} repos; ${tools}${d.sample ? ' (SAMPLE DATA)' : ''}`);
}

main().catch((e) => { console.error('Error: ' + e.message); process.exit(1); });
