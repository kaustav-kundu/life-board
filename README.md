# Life Board

One screen for daily habits and the top tasks of the day. It runs on a Cloudflare Worker. You sign in with Google or an email code, and no device keeps a token.

- **Now:** a short brief, the habits as large tap targets, and the top 3 tasks for each area.
- **Plan:** an Eisenhower matrix. Pick the tasks for today or tomorrow. Move a task with one tap.
- **Trends:** habit history for 1 week, 5 weeks, 13 weeks, or a full year.
- **Settings:** habits, the task app, the GitHub backup, and keys for the phone widget.

The GitHub Pages copy of this repo runs only the demo, with sample data. The demo sends nothing anywhere.

## How it works

```
iPhone, iPad, Mac ─► Cloudflare Access (sign-in) ─► Worker ─► D1: data files, encrypted tokens, widget keys
Phone widget ─► /api/widget (widget key) ─────────┘    ├─► the task app (Todoist), with the user's token
Each night ─► the Worker copies each user's changed files to that user's private GitHub repo
```

| Data | Home |
|---|---|
| Tasks | The task app (now: Todoist). The Worker calls it with the user's token. |
| Habits, notes, daily picks, settings | Cloudflare D1, and each night a copy in the user's private GitHub repo |
| Tokens (task app, GitHub backup) | D1, encrypted with the Worker secret `DATA_KEY`. The API never sends a token back. |
| Who you are | Cloudflare Access. The Worker checks the signed Access token on each request. |

- **More than one person.** Each person signs in with their own login. Every query filters by the email of that login, so one person never sees the data or tokens of another. The admin of the Cloudflare account can still reach all data. A person who wants full separation deploys their own copy.
- **Offline.** Each device keeps a full local copy and works offline. A sync merges record by record, and the newest record wins.
- **Task apps.** Each task app is a small source in `worker/src/tasks.js` with one common task shape. Todoist is the first.

Data files (the same in D1 and in the GitHub backup):

- `config.json`: habits, areas, board settings, the time zone.
- `habits/YYYY-MM.json`: check marks, notes, and picks for one month.

## Priority rule

Levels are P1 to P4, as in the Todoist app. The date raises the level:

- 7 days or fewer to the date: 1 level up.
- 2 days or fewer: 2 levels up.
- Due today or late: P1.

The date is the earlier of the due date and the deadline. The rule changes only the order on the board. It does not change the task in the task app.

## History states

A day has one of these states for each habit:

- **Done** or **not done**, from a mark.
- **No record:** no mark, and the day is before the first day of use (`started` in `config.json`). Rates do not count these days.
- From the first day of use, a day with no mark counts as not done.

## Design rules

1. Paper and ink. One warm background, one text colour, hairlines. No boxes with shadows.
2. Two accents with one job each. Moss means done. Ember means now: today, P1, late.
3. Type does the work. A serif for the date, numbers, and headings. A sans for controls.
4. Circles are marks. A habit, a task check, and a calendar day are all circles.
5. Space before lines. A rule in ink starts a section. A pale rule divides rows.
6. Motion only as an answer to a touch.

The fonts are system fonts, so the board loads no font files.

## Run your own board

You need a Cloudflare account (the free plan is enough) and Node.js.

1. Install the tools: `npm install`.
2. Sign in to Cloudflare: `npx wrangler login`.
3. Make the database: `npx wrangler d1 create life-board`.
4. Copy `wrangler.example.jsonc` to `wrangler.jsonc`. Put the `database_id` from step 3 in it.
5. Make the tables: `npm run db:migrate`.
6. Set the encryption key. The key goes to Cloudflare and shows on no screen:
   ```bash
   openssl rand -base64 32 | npx wrangler secret put DATA_KEY
   ```
7. Deploy: `npm run deploy`. Wrangler prints the address, such as `https://life-board.<you>.workers.dev`.
8. Turn on sign-in:
   1. In the Cloudflare dashboard, open Zero Trust and choose a team name and the free plan.
   2. Open Workers, then life-board, then Settings, then Domains & Routes. Enable Cloudflare Access.
   3. In Zero Trust, open the new Access application. Put your email (and the emails of other people) in its policy.
   4. Copy the team domain and the application's AUD tag into `wrangler.jsonc` (`ACCESS_TEAM`, `ACCESS_AUD`). Deploy again.
   5. Add a second Access application for the path `/api/widget` on the same address, with a Bypass policy. The widget signs in with its own key.
   6. Optional: add Google as a login method (Zero Trust, Settings, Authentication). The email code works without it.
9. Open the address and sign in. In Settings, connect Todoist and the backup repo.

To move old data from a GitHub data repo into D1:

```bash
node tools/data-to-sql.mjs --email <your login email> --dir <data repo folder> > data.sql
npx wrangler d1 execute life-board --remote --file data.sql
```

## Set up a device

1. Open the board's address and sign in.
2. On an iPad or iPhone: in Safari, use Share, then Add to Home Screen.

For an iPad that shows the board all day: connect the charger, set Auto-Lock to Never, and turn on "Keep the screen on" in Settings.

## Phone widget

The widget shows today's habits and the top tasks on the Home Screen, the Lock Screen, and in StandBy. It runs in Scriptable, a free iOS app that runs JavaScript widgets. The Worker computes what to show, with the same rules as the board.

1. Install Scriptable.
2. In the board, open Settings, Phone widget. Copy the widget script.
3. In Scriptable, tap +, paste, and name the script `Life Board`.
4. In the board, make a widget key and copy it.
5. Run the script once in Scriptable. Type the board address and paste the key. It checks the connection.
6. Add a Scriptable widget, edit it, and choose the script `Life Board`.

| Size | Shows |
|---|---|
| Small | The date, the habit marks, the top 3 tasks |
| Medium | The date, the habits by name, the top 5 tasks with dates |
| Large | The habits, the top 4 tasks for each area, the counts |
| Lock Screen | The top 3 tasks (rectangle), the habits done (circle), 1 line (inline) |

- Widget parameter: an area name such as `work` or `home` shows only that area.
- A tap on a task opens it in the task app. A tap on any other part opens the board.
- A widget key can only read what the widget shows. Remove a key in Settings to stop it.
- iOS decides when the widget updates, often every 15 minutes or more. A habit that you mark on the board can show late in the widget.
- With no network, the widget shows the last data and the time of that data.

## Test

```bash
npm test
```

The tests run the Worker against a D1 stand-in on Node's SQLite, with signed test tokens and stand-ins for Todoist and GitHub. The widget tests run the Scriptable script against a fake Scriptable API and the real Worker code.

## Import old marks from Obsidian

The tool reads the frontmatter of daily notes named `YYYY-MM-DD.md`.

```bash
node tools/import-obsidian.mjs --notes <notes folder> --out <data repo folder> --map "Walk=walk,Read=read"
```

It prints a summary and changes nothing. Add `--write` to save the month files. The rules are at the top of the tool file.

## Limits

- If P1 shows as P4, turn on "My priorities look reversed" in Settings.
- Habits are yes or no. There are no number habits yet.
- A recurring task has no Move button, because a new date can remove the repeat rule in Todoist.
- The brief counts open tasks only. It does not know which tasks you completed.
- The widget cannot mark a habit or a task. A tap opens the board or the task app.
- D1 keeps restore points for 7 days on the free plan. The nightly GitHub copy keeps the long history.
