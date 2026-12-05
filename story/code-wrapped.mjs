#!/usr/bin/env node
// Code Wrapped from the command line.
//
// Does the collecting for you: reads your git history (one repo or a folder of
// repos) and the local usage logs of your AI coding tools, then writes the
// Code Wrapped web app with your numbers already inside it. Open the file on
// your phone and it plays straight away.
//
//   node story/code-wrapped.mjs                          (this repo, last 365 days)
//   node story/code-wrapped.mjs --repos ~/code --name NIKO
//   node story/code-wrapped.mjs --year 2026 --out wrapped-2026.html
//   node story/code-wrapped.mjs --export stats.json      (numbers only; drop it into the web app)
//   node story/code-wrapped.mjs --sample                 (placeholder numbers)
//   add --no-open to skip opening the result in your browser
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
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(HERE, '..', 'web', 'index.html');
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
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (d) => `${MON[d.getMonth()]} ${d.getDate()}`;
const comma = (n) => Math.round(n).toLocaleString('en-US');
const shortText = (v) => (v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(Math.round(v)));

// ---- the window ------------------------------------------------------------

function windowOf() {
  const today = new Date();
  if (args['all-time']) return { since: null, until: null, sinceMs: 0, untilMs: Infinity, label: 'All time' };
  if (args.year) {
    const y = Number(args.year);
    return { since: `${y}-01-01`, until: `${y}-12-31`, sinceMs: new Date(y, 0, 1).getTime(), untilMs: new Date(y + 1, 0, 1).getTime(), label: String(y) };
  }
  const since = args.since ? String(args.since) : dayKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 364));
  const until = args.until ? String(args.until) : null;
  return { since, until, sinceMs: fromKey(since).getTime(), untilMs: until ? fromKey(until).getTime() + DAY : Infinity, label: until || args.since ? null : 'Last 365 days' };
}

// ---- git -------------------------------------------------------------------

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
    for (const e of ents) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') walk(path.join(dir, e.name), depth + 1);
  };
  for (const r of roots) walk(path.resolve(home(r)), 0);
  return found;
}

function authorSet(repos) {
  if (args['all-authors']) return null;
  const set = new Set(list('author').map((s) => s.toLowerCase()));
  if (set.size) return set;
  const email = (a) => { try { return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().toLowerCase(); } catch { return ''; } };
  const g = email(['config', '--global', 'user.email']);
  if (g) set.add(g);
  for (const r of repos) { const e = email(['-C', r, 'config', 'user.email']); if (e) set.add(e); }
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
  let used = 0;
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
      let add = 0;
      for (const l of lines.slice(1)) {
        const m = l.split('\t');
        if (m.length < 3) continue;
        const p = m.slice(2).join('\t').replace(/\{[^{}]*? => ([^{}]*?)\}/g, '$1').replace(/^.* => /, '').replace(/\/\//g, '/');
        files.add(repo + '\0' + p);
        if (m[0] === '-' || SKIP.test(p)) continue;
        const n = Number(m[0]) || 0;
        add += n;
        const lang = LANG[(p.split('.').pop() || '').toLowerCase()];
        if (lang) langs[lang] = (langs[lang] || 0) + n;
      }
      commits.push([Number(at) * 1000, add]);
      mine++;
    }
    if (mine) used++;
  }
  if (!commits.length) {
    throw new Error(`No commits found${authors ? ' by ' + [...authors].join(', ') : ''} in that window. Try --all-authors, --author <email> or --all-time.`);
  }
  return { commits, files: files.size, langs, repos: used };
}

// ---- AI tools --------------------------------------------------------------
// ai = { tool: { "YYYY-MM-DD": [24 hourly totals, untimed total] } }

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
const envDirs = (v) => (v ? String(v).split(',').map((s) => home(s.trim())).filter(Boolean) : null);

async function claude(add) {
  const roots = envDirs(args['claude-dir']) || envDirs(process.env.CLAUDE_CONFIG_DIR) || [path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.config', 'claude')];
  const seen = new Set();
  for (const root of roots) {
    for (const f of walk(path.join(root, 'projects'), (p) => p.endsWith('.jsonl'))) {
      for await (const l of lines(f)) {
        if (!l.includes('"usage"')) continue;
        let o; try { o = JSON.parse(l); } catch { continue; }
        const m = o.message, u = m && m.usage;
        if (!u || !o.timestamp || m.model === '<synthetic>') continue;
        if (m.id && o.requestId) { const id = m.id + ':' + o.requestId; if (seen.has(id)) continue; seen.add(id); }
        add('Claude Code', Date.parse(o.timestamp), (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) + (NO_CACHE ? 0 : u.cache_read_input_tokens || 0));
      }
    }
  }
}

async function codex(add) {
  const roots = envDirs(args['codex-dir']) || envDirs(process.env.CODEX_HOME) || [path.join(os.homedir(), '.codex')];
  for (const root of roots) {
    for (const sub of ['sessions', 'archived_sessions']) {
      for (const f of walk(path.join(root, sub), (p) => p.endsWith('.jsonl'))) {
        // token_count carries a running session total. Count each step's growth once.
        let prev = null;
        for await (const l of lines(f)) {
          if (!l.includes('token_count')) continue;
          let o; try { o = JSON.parse(l); } catch { continue; }
          const p = o.payload;
          if (o.type !== 'event_msg' || !p || p.type !== 'token_count' || !p.info) continue;
          const tot = p.info.total_token_usage, last = p.info.last_token_usage;
          const size = (u) => (u ? (u.total_tokens ?? (u.input_tokens || 0) + (u.output_tokens || 0)) - (NO_CACHE ? u.cached_input_tokens || 0 : 0) : 0);
          let n;
          if (tot && Number.isFinite(tot.total_tokens)) { const cur = size(tot); n = prev === null ? (last ? size(last) : cur) : cur - prev; prev = cur; }
          else n = size(last);
          add('Codex', Date.parse(o.timestamp), n);
        }
      }
    }
  }
}

async function gemini(add) {
  const roots = envDirs(args['gemini-dir']) || envDirs(process.env.GEMINI_DATA_DIR) || [path.join(home(process.env.GEMINI_CLI_HOME || '~/.gemini'), 'tmp')];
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
        add('Gemini CLI', Date.parse(m.timestamp || meta.lastUpdated || meta.startTime), n);
      }
    }
  }
}

function imports(add) {
  for (const spec of list('import')) {
    const at = spec.indexOf('=');
    if (at < 1) throw new Error(`--import needs Name=file.json, got "${spec}"`);
    const o = JSON.parse(fs.readFileSync(home(spec.slice(at + 1)), 'utf8').replace(/^\uFEFF/, ''));
    for (const r of o.daily || o.data || []) {
      const date = String(r.date || '').slice(0, 10);
      const n = r.totalTokens ?? (r.inputTokens || 0) + (r.outputTokens || 0) + (r.cacheCreationTokens || 0) + (NO_CACHE ? 0 : r.cacheReadTokens || 0);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) add(spec.slice(0, at), null, n, date);
    }
  }
}

async function readAI(win) {
  const ai = {};
  const add = (tool, t, n, date) => {
    if (!(n > 0)) return;
    let d;
    if (t != null) { if (!Number.isFinite(t) || t < win.sinceMs || t >= win.untilMs) return; d = new Date(t); }
    else { d = fromKey(date); if (d.getTime() < win.sinceMs || d.getTime() >= win.untilMs) return; }
    const k = dayKey(d), days = (ai[tool] ||= {}), arr = (days[k] ||= new Array(25).fill(0));
    arr[t != null ? d.getHours() : 24] += n;
  };
  if (!args['no-ai']) { await claude(add); await codex(add); await gemini(add); imports(add); }
  return ai;
}

// ---- main ------------------------------------------------------------------

async function main() {
  const win = windowOf();
  let raw;
  if (args.sample) raw = { useSample: true };
  else {
    const git = readGit(win);
    const ai = await readAI(win);
    const ts = git.commits.map((c) => c[0]);
    raw = {
      name: typeof args.name === 'string' ? args.name : '',
      label: win.label || `${shortDate(new Date(Math.min(...ts)))} to ${shortDate(new Date(Math.max(...ts)))}`,
      noCache: NO_CACHE, generatedAt: new Date().toISOString(), git, ai,
    };
    const totals = Object.entries(ai).map(([t, days]) => `${t} ${shortText(Object.values(days).flat().reduce((a, b) => a + b, 0))}`);
    console.log(`${comma(git.commits.length)} commits in ${git.repos} ${git.repos === 1 ? 'repo' : 'repos'}; ${totals.length ? totals.join(', ') : 'no AI logs found'}`);
  }
  if (args.export) {
    fs.writeFileSync(home(String(args.export)), JSON.stringify(raw));
    console.log(`Wrote ${args.export}. Drop it into the Code Wrapped page.`);
    if (!args.out) return;
  }
  const app = fs.readFileSync(APP, 'utf8');
  const slot = '<script type="application/json" id="cw-data"></script>';
  if (!app.includes(slot)) throw new Error('web/index.html is missing the data slot');
  const out = home(String(args.out || 'code-wrapped.html'));
  fs.writeFileSync(out, app.replace(slot, () => `<script type="application/json" id="cw-data">${JSON.stringify(raw).replace(/</g, '\\u003c')}</script>`));
  console.log(`Wrote ${out}. Send it to your phone to tap through it there.`);
  if (!args['no-open']) openFile(path.resolve(out));
}

// Open the finished story in the default browser. Best effort: if it fails,
// the path above is all anyone needs.
function openFile(file) {
  const [cmd, a] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]]
    : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
  try { spawn(cmd, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch {}
}

main().catch((e) => { console.error('Error: ' + e.message); process.exit(1); });
