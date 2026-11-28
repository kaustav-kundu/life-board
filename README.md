# Life Board

One screen for daily habits and the top tasks of the day. It is a static web app with no server and no build step.

- **Now:** a short brief, the habits as large tap targets, and the top 3 tasks for each area.
- **Plan:** an Eisenhower matrix. Pick the tasks for today or tomorrow. Move a task with one tap.
- **Trends:** habit history for 1 week, 5 weeks, 13 weeks, or a full year.
- **Settings:** add, rename, and archive habits. Connect Todoist and the sync repo.

Open `?demo` for sample data. The demo sends nothing to Todoist or GitHub.

## Where the data lives

| Data | Home | How the board reaches it |
|---|---|---|
| Tasks | Todoist | Todoist API v1, from the browser |
| Habits, notes, daily picks, settings | A private GitHub repo | GitHub contents API, from the browser |
| Tokens | The browser of each device | Sent only to their own API |

This repo holds code only. Each device keeps a full local copy of the data and works offline. A sync merges record by record, and the newest record wins.

Files in the data repo:

- `config.json`: habits, areas, board settings.
- `habits/YYYY-MM.json`: check marks, notes, and picks for one month.

## Priority rule

Levels are P1 to P4, as in the Todoist app. The date raises the level:

- 7 days or fewer to the date: 1 level up.
- 2 days or fewer: 2 levels up.
- Due today or late: P1.

The date is the earlier of the Todoist due date and the Todoist deadline. The rule changes only the order on the board. It does not change the task in Todoist.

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

## Run on a laptop

```bash
python3 -m http.server 8377
```

Then open `http://localhost:8377/?demo`.

## Test

```bash
node --test tests/
```

## Set up a device

1. Open the board and go to Settings.
2. Todoist: paste the API token from Todoist (Settings, Integrations, Developer).
3. Sync for habits: enter the GitHub user, the private data repo, and a fine-grained token. Give the token access to that one repo, with Contents set to read and write.
4. Projects: choose Work, Home, or Hide for each Todoist project.
5. iPad or iPhone: in Safari, use Share, then Add to Home Screen.

For an iPad that shows the board all day: connect the charger, set Auto-Lock to Never, and turn on "Keep the screen on" in Settings.

Each device keeps its own tokens because the board has no server. A static page has no private place to keep a token for all devices. The private data repo cannot hold the tokens either, because a device needs a token to read that repo.

## Phone widget

The widget shows today's habits and the top tasks on the Home Screen, the Lock Screen, and in StandBy. It runs in Scriptable, a free iOS app that runs JavaScript widgets. It uses the same rules and order as the board.

1. Install Scriptable.
2. In the board, open Settings, then "Copy the widget script".
3. In Scriptable, tap +, paste, and name the script `Life Board`.
4. Run the script once in Scriptable. Type the Todoist token and the GitHub user, repo, and token. Use "Check the connection".
5. Add a Scriptable widget, edit it, and choose the script `Life Board`.

| Size | Shows |
|---|---|
| Small | The date, the habit marks, the top 3 tasks |
| Medium | The date, the habits by name, the top 5 tasks with dates |
| Large | The habits, the top 4 tasks for each area, the counts |
| Lock Screen | The top 3 tasks (rectangle), the habits done (circle), 1 line (inline) |

- Widget parameter: an area name such as `work` or `home` shows only that area.
- A tap on a task opens it in Todoist. A tap on any other part opens the board.
- The tokens stay in the iOS Keychain of the phone.
- iOS decides when the widget updates, often every 15 minutes or more. A habit that you mark on the board can show late in the widget.
- With no network, the widget shows the last data and the time of that data.

The script is one file, `widget/Life Board.js`. The build tool makes it from `js/core.js`, `js/todoist.js`, `js/widget-model.js`, and `widget/main.js`. After a change to one of these files, build it again:

```bash
node tools/build-widget.mjs
```

A test fails if the built file is out of date. The tests run the built script against a fake Scriptable API (`tests/fake-scriptable.js`).

## Import old marks from Obsidian

The tool reads the frontmatter of daily notes named `YYYY-MM-DD.md`.

```bash
node tools/import-obsidian.mjs --notes <notes folder> --out <data repo folder> --map "Walk=walk,Read=read"
```

It prints a summary and changes nothing. Add `--write` to save the month files. The rules are at the top of the tool file.

## Limits

- The Todoist calls passed tests with a stand-in API only. The first run with a real token is the true test.
- If P1 shows as P4, turn on "My priorities look reversed" in Settings.
- Habits are yes or no. There are no number habits yet.
- A recurring task has no Move button, because a new date can remove the repeat rule in Todoist.
- The brief counts open tasks only. It does not know which tasks you completed.
- The widget passed tests with a fake Scriptable API only. The first run on a phone is the true test.
- The widget cannot mark a habit or a task. A tap opens the board or Todoist.
