# Heardback

In-app feedback that tells people when their report ships.

Heardback adds a **?** button to every page of your web app. People take a screenshot, mark it up,
hide anything private, and send it with the page address and the errors the page hit. Your team
triages it, and when the fix or feature goes live, the reporter gets one email and a banner that says
"Your feedback #N is in." That last step is the point: people keep reporting when they hear back.

## What you get

- **Capture**: one-click screenshot of what is on screen, with Pen, Box and Hide (solid redaction),
  or an image of their own. Password and card fields are always blacked out. Page address with
  tokens removed, screen size, browser, recent script errors and failed requests, and the last few
  clicks and page changes.
- **Point at it**: people click the exact element they mean; the report keeps a stable selector and
  pins it on the screenshot.
- **Triage**: a board and a filterable list, priority, tags, assignee, merging of duplicates, a
  detail view, a copy-as-prompt button for coding agents, one-click issues in GitHub, GitLab or any
  tracker, a private staff note, and CSV export.
- **Review links**: show the widget only to admins and people with a link, for client sign-off.
- **Known issues and Roadmap**: public pages so people do not report the same thing twice, and a
  roadmap where shipping an item notifies everyone linked to it.
- **Closure notice**: a "fixed" email that says whether it was a fix or a new feature, with optional
  how-to steps and a help-page link, plus an in-app banner until the reporter opens it.
- **Review API**: a bearer-token API and a small CLI so a script or a scheduled coding agent can read
  reports, open issues, and close the loop. An optional twice-daily review routine is included.
- **Housekeeping**: new-report alerts to admins, page usage counts, and retention (screenshots
  deleted 180 days after a report closes).

## How it is built

Heardback is a **porting kit**, not a framework plugin. The reference server is plain JavaScript
(ES modules, no dependencies) written against five small adapters you supply: database, file
storage, auth, email and error log. The browser widget is vanilla JavaScript with one dependency,
`html-to-image`. Use it as is in a Node app, or hand `dist/PORTING-GUIDE.md` to a developer or a
coding agent and port it to your stack.

```
client/      widget (feedback.js, widget.html, feedback.css)
server/      feedback-core.js (pure helpers), feedback-server.js (handlers)
migrations/  sqlite.sql, postgres.sql
routine/     feedback-cli.sh, review-prompt.md (optional scheduled review)
examples/    SQLite and Postgres db adapters
docs/        GUIDE.md: behavior, endpoints, security rules, install checklist, acceptance tests
test/        node:test suites (SQLite and Postgres)
```

## Quick start

1. Run the migration for your database (`migrations/sqlite.sql` or `migrations/postgres.sql`). Upgrading
   from 2.0: run `migrations/upgrade-2.1.sql`.
2. Build a `ctx` object from your app's database, file storage, auth, email and error log. See
   `examples/` and section 3 of the guide.
3. Route the endpoints in section 7 of the guide to the handlers in `server/feedback-server.js`.
4. Add `client/widget.html`, `client/feedback.css` and `client/feedback.js` to your layout, and set
   the host settings at the top of `feedback.js`.
5. Schedule `sweep()` hourly and `purgeRetention()` daily.
6. Walk the install checklist (section 22) and the acceptance tests (section 23).

## Tests

```
npm test                 # SQLite (node:sqlite, Node 22.5 or later)
TEST_DB=pglite PGLITE_PATH=/path/to/@electric-sql/pglite/dist/index.js npm test   # Postgres
```

## Security

Screenshots are checked by magic bytes and served with `nosniff`. Reporter writes require a same-origin
request. Tokens are removed from page addresses. The review API is off until you set a token, and
compares it in constant time. Everything a reporter writes is treated as data when handed to a
coding agent. See `SECURITY.md` and section 19 of the guide.

## License

MIT. See `LICENSE`.
