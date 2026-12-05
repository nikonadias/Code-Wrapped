# Code Wrapped

A Claude Code skill that turns a git repo's history into a shareable, Spotify-Wrapped style stats card, plus a tap-through story of your year across repos and AI tools.

Point it at a repo. It asks you a few questions, reads the log, does the math, and hands you two ready-to-post images.

| File | Size | Where it goes |
|---|---|---|
| `card-feed.png` | 1080x1350 (4:5) | **The grid post.** Instagram caps portrait at 4:5 - post a 9:16 to feed and it crops the bottom off, which is the era row. |
| `card.png` | 1080x1920 (9:16) | Stories, Reels cover, TikTok. Full bleed. |

Same numbers, same markup, denser type in the 4:5. Self-contained HTML comes along too, if you want to re-theme or open it on a phone.

![Code Wrapped, 4:5 feed card](example/preview-feed.png)

<sub>Above: the 4:5 feed card. The 9:16 story version is <a href="example/preview.png">example/preview.png</a>.</sub>

Two details make it actually phone-safe:

- **It scales to the viewport.** On a 390px phone the 9:16 renders at 390x667. No horizontal scroll, no dead space under it, nothing cut off.
- **The clock bars are static HTML, not JS-generated.** Open it over `file://`, in an in-app browser, with scripts blocked, whatever. The data is still there.

## What it counts

| Stat | How it is measured |
|---|---|
| Lines written | Added lines across `--all --no-merges`, with lockfiles, `node_modules/`, `dist/`, `vendor/`, `.min.` and `.db` filtered out |
| Files | Unique paths ever touched |
| Commits | `git rev-list --all --no-merges --count` |
| Focused hours | Session-gap method. A gap over 90 minutes starts a new session, in-session gaps are summed. Conservative floor, not a guess. |
| Code clock | Commits per hour of day, local time, 24 bars, with a labelled y-axis so any hour is readable and not just the peak |
| Docs vs code | Conventional-commit prefixes. `docs:` on one side, everything else on the other. |
| Era time machine | The same line count at 2000 / 2010 / 2020 / Nov 2025 tooling rates against 20 person-hours a day, next to what it actually took with your AI tool |
| Date range | The real first and last commit in scope, not the window you asked for |

The era row is the point of the card. It puts "this took me 16 weeks" next to "this was 27 years of work in 2000."

Those era rates are a rough industry-shaped model, not a measurement. It is a brag, not a benchmark.

## What it asks you

Before it runs anything:

1. **Which AI coding tool to credit** - Claude Code, Cursor, Copilot, Codex, or your own. It goes in the highlighted final cell. Keep it short; the cell does not wrap.
2. **The name above the title** - a handle, a team name, or nothing.
3. **Full history or a date window.**
4. **Which repo** - defaults to the current directory.

## Safety

Worth knowing before you run it on a repo that is not yours.

**It reads** `git log` and `git rev-list`. Commit metadata only: timestamps, subject-line prefixes, changed paths, added-line counts.

**It never:**

- reads file contents, only the numbers in `--numstat`
- writes anything outside the output directory
- makes a network request, installs a dependency, or calls an API
- touches the working tree, the index, refs, or any remote - every git command is read-only
- reads `.env`, credentials, or anything outside the git history
- uploads, publishes or posts the card anywhere

The output is a local file. Publishing is always your own action.

**On a private or client repo, know what the card discloses.** It is derived data, and derived data still tells people things: total commits, total lines and file count give away the size and pace of the project; the code clock is an hour-by-hour activity histogram, so it shows when that person or team works, nights and weekends included; the header states the first and last commit dates. None of it is source code. On a client engagement it is often commercially sensitive anyway, and the histogram is personal information about whoever wrote the commits.

`--all` counts **every** author in the history. On a shared repo the focused hours and the clock are the team's, not yours. Say so if you post it.

## Install

Skills live in `~/.claude/skills/`. On Windows that is `%USERPROFILE%\.claude\skills\`.

```bash
git clone https://github.com/nikonadias/Code-Wrapped.git
cp -r Code-Wrapped/skills/code-wrapped ~/.claude/skills/
```

PowerShell:

```powershell
git clone https://github.com/nikonadias/Code-Wrapped.git
Copy-Item -Recurse Code-Wrapped\skills\code-wrapped "$env:USERPROFILE\.claude\skills\"
```

Restart Claude Code. Confirm it loaded with `/code-wrapped`.

For a project-local install instead, drop it in `.claude/skills/code-wrapped/` inside the repo.

## Use

```
/code-wrapped
```

Or just ask: "make me a code wrapped for this repo."

Optional inputs, if you would rather not be asked:

- **repo** - path to the git repo. Defaults to the current directory.
- **name** - the eyebrow over the title, like `NIKO`.
- **tool** - the AI coding tool credited in the last era cell.
- **range** - a date window, for example `--since=2026-01-01 --until=2026-12-31`. Defaults to full history.
- **out** - output directory. Defaults to `<repo>/scratch/code-wrapped/`.
- **format** - `story`, `feed`, or both. Defaults to both.

You get four files: `card-feed.png` (4:5, the grid post), `card.png` (9:16, stories), and the `index.html` / `index-feed.html` behind them. The PNGs are what you post.

## Re-theme it

Everything visual is in the `:root` block at the top of `skills/code-wrapped/template.html`.

```css
--navy0:#102450; --navy1:#0b1c3f; --navy2:#081530;   /* card gradient */
--paper:#f4f3ee;                                      /* text */
--orange:#FF5B1F; --orange2:#FF7841;                  /* the one accent */
```

Swap those five values and both formats follow. The 4:5 variant is a `.feed` class on the stage that overrides the type scale and the plot height - if you add a section, edit both blocks or the feed card silently clips. The clock bars use a fixed-scale gradient so taller bars reveal more of the ramp. Keep `background-size:100% <plot height>px; background-position:bottom` if you restyle them - 176px story, 118px feed, and it must match the plot box or the ramp misaligns.

Both cards are fixed px designs (1080x1920 and 1080x1350). Leave `.fit` as a plain block; the scale script sets its height so nothing pools underneath. Setting `display:flex` on the wrapper shrinks the stage and cramps everything on narrow viewports.

The stage uses `justify-content:space-between`, so spare vertical room spreads evenly between tiles. Add a section and you must re-run the fit check - the slack absorbs small additions silently right up until it does not.

## House rules the skill enforces

- No emojis anywhere on the card. Icons are inline SVG or typographic only.
- One accent color. Orange carries the eye, nothing else competes.
- Layout is verified numerically before it is called done, not eyeballed, **for each format separately**. Step 4 asserts the content overflows that format's box by exactly 0, that all 24 bars exist, that the gridlines land where that format puts them (0/88/176 story, 0/59/118 feed), that no nowrap label is clipped, that every tile's content shares a left edge, and that a 390px viewport produces no horizontal scroll.

## Example

`example/` holds a real card in both formats - `preview-feed.png` / `index-feed.html` (4:5) and `preview.png` / `index.html` (9:16) - generated from a private repo over 2026-05-07 to 2026-08-25: 781K lines, 3,733 files, 1,466 commits, 188 focused hours, peak hour 8pm.

## Code Wrapped story

`story/code-wrapped.mjs` turns your year into a tap-through story, Spotify Wrapped style. One fact per screen, each with its own animated reveal. You open it on a phone and tap through.

![Code Wrapped story, every screen](example/preview-story.png)

<sub>Above: every screen of `example/story.html`, made with `--sample` placeholder numbers. Each screen says "Sample data".</sub>

The screens, in order (a screen is skipped when there is nothing to show):

| Screen | The fact | The animation |
|---|---|---|
| Intro | Your name, the date range, how many repos and AI tools | Title rises in |
| Lines | Lines of code written | Count-up |
| Commits | Commits, files, focused hours | Count-up |
| Favorite time | The hour you commit most | A clock hand sweeps around and lands on it |
| Persona | Early Bird, Day Shifter, Sunset Shipper or Night Owl | Word drops in |
| Favorite day | The weekday you commit most | The Skeypr week wheel spins and lights that day |
| Streak | Longest run of days with a commit | One dot per day pops in |
| Language | Your top language, with the next three | Bars grow |
| Biggest day | The day with the most lines | The year rises as a skyline, that day lit |
| Tokens | Tokens through all your AI tools | Count-up |
| Go-to AI | Your most used AI tool, with the split | Bars grow |
| Era | How long 2000-era hand coding would have taken, struck out, then how long it took you | Strike-through, then the real number |
| Wrap | Five headline numbers and Watch again | Tiles rise in |

### Run it

Run it on the machine where you code. Node 18 or newer, no install:

```bash
node story/code-wrapped.mjs --repos ~/code --name NIKO
```

It writes `code-wrapped.html`. Open it on your phone: tap the right side to go on, the left side to go back, hold to pause.

- `--repos <folder>` finds every git repo under that folder, up to four levels deep, and counts each commit once. Default: the current folder.
- Only **your** commits count: the emails in your git config. Use `--author a@x.com,b@y.com` to set them, or `--all-authors` for everyone.
- `--year 2026`, `--since 2026-01-01 --until 2026-06-30`, or `--all-time`. Default: the last 365 days.
- `--export stats.json` saves the numbers. `--data stats.json` builds the story from that file, on any machine.
- `--sample` uses placeholder numbers.

### AI tools it reads

Found automatically when their logs are on the machine:

| Tool | Where |
|---|---|
| Claude Code | `~/.claude/projects/**/*.jsonl` (or `CLAUDE_CONFIG_DIR`) |
| Codex CLI | `~/.codex/sessions` and `archived_sessions` (or `CODEX_HOME`) |
| Gemini CLI | `~/.gemini/tmp/*/chats/*.json` (or `GEMINI_DATA_DIR`) |

For any other tool, export a daily JSON with [ccusage](https://github.com/ryoppippi/ccusage) and add it: `--import "Cursor=cursor-daily.json"`. Imported tools count toward the totals and the go-to AI split, but not the favorite hour, since a daily export has no times.

`--no-cache-reads` leaves cached context out of every token count. `--no-ai` skips AI tools entirely.

Two things to know:

- **Claude Code keeps 30 days of logs by default.** Unless `cleanupPeriodDays` was raised in `~/.claude/settings.json`, older Claude Code days will be missing. Raise it now to keep next year's.
- **Gemini CLI's log format is still changing.** The reader is tolerant, but treat Gemini numbers as best effort.

### What it reads

The same rules as the card. Commit metadata from `git log` (timestamps, emails, changed paths, added-line counts), and from AI logs only token counts and timestamps. It never reads file contents or message text, never makes a network request, and never writes anywhere but the output file. The story discloses when you work, hour by hour; think before you post one made from a client repo.

## License

MIT. See [LICENSE](LICENSE).
