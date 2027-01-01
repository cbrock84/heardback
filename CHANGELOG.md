# Changelog

## Unreleased (2.2.0)

### Added (page guides)
- Help for the page in front of you, from the same ? button. Admins write a guide for a page on the new
  Guides page: a title and up to 12 steps, one per line, each optionally ending in ` | ` and a CSS selector.
  Pages can be exact (`/projects/`), a shape (`/projects/:id/`) or a prefix (`/settings/*`).
- On a page with a guide, the ? opens a menu: Help for this page and Send feedback. Every other page
  keeps the one-press feedback form.
- Show me walks the steps one at a time: it highlights the step's button or field on the page, scrolls
  to it, and moves on when it is clicked or changed. Works inside the embed's shadow root on other sites.
- A guide opens by itself the first time someone visits its page, and once more after it changes.
  Turn that off per guide to keep it in the menu only.
- Did this help, plus opens, Show me and finished counts per guide per day (no names stored), shown on
  the Guides page with the busiest pages that have no guide yet.
- Single-page apps: the widget looks for the page's guide again after each route change.
- Demo sandboxes start with a guide for the sample page.

### Added (guides from your docs)
- Guides file: write guides in one Markdown or JSON file next to your docs. Heardback reads it from an
  https address every hour and on Sync now, or your docs repo's CI pushes it (`PUT /api/feedback/guides`
  with the review token). File guides are read-only on the Guides page and replace their old copies.
- Docs embed: `<div data-heardback-guide="/projects/">` plus `/guide-embed.js` shows a guide's steps on a
  docs page, so the article and the in-app help never drift.
- Drift report: when Show me cannot find a step on the page, the step is counted under Broken steps on
  the Guides page, and the third miss in a day posts to the webhook.
- `client/guides.js`, `app/guides-sync.js`, `migrations/upgrade-2.2.sql` (new tables `feedback_guides` and
  `feedback_guide_events`), `FEEDBACK_GUIDES_ENABLED` (on by default), `FEEDBACK_GUIDES_URL`, section 28 of the guide.

### Added (guides that learn)
- `| @key` in a step means `[data-guide="key"]`, a key kept on the element for guides, and the element
  picker prefers `data-guide`, so guides survive redesigns.
- A No answer or "This step is wrong" opens the feedback form pinned to the guide and step. The Guides
  page lists open pinned reports, and Tell them it's fixed closes them with the usual notice. New table
  `feedback_guide_reports` (in `upgrade-2.2.sql`).

### Added (record a guide)
- Record on the Guides page: do the task once and each click or filled field becomes a step with its
  selector; Stop brings the draft back to edit and save. Point at it adds one step from the live page.
  `client/recorder.js`, served next to `guides.js`.
- Selectors from the picker and the recorder keep attribute values readable (`[aria-label="Open Billing export"]`).
- Saving a new guide on a page that already has one is refused instead of replacing it.

### Hardened after review
- Guides file: headings parse in linear time (a long line could stall the server), Markdown that starts
  with `[` is no longer read as JSON, a file with no guides keeps the current ones, removed guides take
  their counts with them, and saves use upserts so overlapping syncs cannot half-apply.
- `pullGuides()` refuses redirects, private and local hosts, and stops reading at 256 KB.
- The webhook alert names the stored guide page, never request text; `missN` is accepted only for a real
  step with a selector; `GET /embed/guide` is rate-limited; a pushed file over 256 KB is refused early.
- Show me: a text field moves on when it is changed, not clicked; a hidden or late-drawing part is
  watched for instead of reported as broken; a walkthrough carries on across a marked link; on a phone
  the panel shows only the current step and scrolls the part to the top; the menu is never behind the
  panel; opening by itself takes no focus and waits for the page's modal dialogs; Esc works anywhere.
- Guides page: "Show it again" decides whether an edit reopens the guide for everyone; delete asks for a
  tick; "Open this page" link; Opened splits menu opens from first-visit opens; "Broken steps".

### Changed
- Review routine: each new report is scored first (severity, enough to reproduce, matching console
  errors, duplicate, already exists, reporter blocked), each answer with a confidence. The routine
  sets priority and tags only at 0.85 or more and merges a duplicate only at 0.9 or more; from 0.6 it
  suggests a priority in the Decide email, and below that it flags the report for a person. A
  one-line triage summary goes in `staff_note`, and the Decide email lists the highest priority first.
  Replace your scheduled run with the new prompt to use it.
- The ? button carries `data-fb-fab` instead of `data-fb-open`; the menu's Send feedback item and any
  other `[data-fb-open]` element still open the form. Hosts that copied `widget.html` should copy it again.

## 2.1.0 (2026-12-08)

### Added (install)
- One-line install on any site: `<script src="https://<your heardback>/embed.js" async></script>`.
  The button runs in a shadow root, reports go to the app across origins (CORS, no cookies), and only
  sites listed under Settings > Install or `EMBED_ORIGINS` may send. Unsigned reporters give an email
  in the form; signed reporters (HMAC of the email with the identity key) skip it and see a
  "your feedback is in" notice on the site.
- `injector/`: a Cloudflare Worker that adds the snippet to every HTML page of a site, with its own
  Deploy button. Adds the Heardback address to the page's Content-Security-Policy.
- `docs/INSTALL.md`: snippet, Cloudflare, Zaraz, Google Tag Manager, Netlify, WordPress, Shopify, CSP,
  and signing examples.
- First-run setup: `APP_SECRET` and `ADMIN_PASSWORD` are optional. The secret is generated and kept in
  the database; the first person to open `/setup` chooses the admin password.

### Added (standalone app)
- `app/`: run Heardback as its own site with `npm start`: sign-in, reporter pages, board, list, detail,
  admin roadmap, and a sample page with the widget. No npm dependencies.
- Runs on Node (SQLite file, screenshots on disk) or Cloudflare Workers (D1, R2), with a Dockerfile,
  docker-compose, `render.yaml`, `railway.json`, `wrangler.jsonc`, and Deploy buttons.
- Demo mode: a private sandbox per visitor with sample reports, an on-page outbox instead of email,
  rate limits, and every sandbox deleted after an hour.
- Rate limits on every write, a strict CSP on every page, signed cookies, and `TRUSTED_EMAIL_HEADER`
  for running behind your own sign-in.
- `ctx.scope = { orgId }` limits the admin list and board to one organization's reports.
- Admin dashboard: sidebar layout with light and dark modes, an Overview page (new this week, open,
  median days to fix, reporters told, reports per day for 30 days, latest reports), and field help in
  "i" hovers.
- Bulk edits on the reports list: state, priority, assignee and a tag for every selected report.
  Moving to Fixed skips reports without a What changed note.
- Keyboard and speed: a command menu (Ctrl/Cmd+K or /) for pages, filters, a report number or a
  search; j and k to move through the list or board, 1 to 5 to set the state, e to jump to triage,
  x to select; ? lists every shortcut. Shift-click selects a range on the list.
- Board cards drag between columns (Alt with an arrow key moves a focused card). A List / Board
  toggle keeps the current filters. Assignee fields suggest admins and existing assignees.
- Settings page: product name, brand color and logo (admin and emails), sender name, sign-off,
  support email and email footer, stored in the database (`hb_settings`). A live preview of the
  fixed email and a "Send me a test" button.
- New report webhook: JSON with a `text` line, so Slack and Teams incoming webhooks work as is.
  HTTPS only; off in the demo.
- Emails take an optional logo (`EMAIL_LOGO_URL`) and footer (`EMAIL_FOOTER`).

### Added
- Element picker: "Point at it on the page" picks the exact element. The report stores its stable
  selector (test id, id, labelled attribute, or a short path), visible text, and its box in the
  screenshot, which is outlined on capture and pinned on the admin screenshot. The hand-off and the
  review API include it.
- Trail: the last 20 clicks and page changes before sending, paths only, sent with the report.
- Private fields (password, card, one-time code, and anything marked `data-fb-ignore`) are blacked
  out on every screenshot.
- Board: one column per state, sorted by priority, with quick moves (state, priority, assign to
  me) and filters by words, kind, priority, tag and assignee. The list takes the same filters.
- Priority (P1 to P3), tags and assignee on every report, in triage, the review API and the CSV.
- Merge duplicates: merged reports leave the board and the API list, and each reporter hears back
  when the report that stays ships. Unmerge puts one back.
- Review links (`FEEDBACK_AUDIENCE=review`): the widget shows only to admins and people who opened
  a link with the review key, for client sign-off or a beta group.
- `migrations/upgrade-2.1.sql` for 2.0 databases.

### Changed
- Moving a report to Fixed from the board without a What changed note opens the report instead.
- The disclosure line in the form names the trail and the blacked-out fields.

### Fixed
- A page with a transparent background no longer captures as a black screenshot.

## 2.0.0 (2026-12-01)

Rewritten from the single-file porting guide (1.x) into a tested reference kit.

### Added
- Reference server against five adapters (db, files, auth, email, errors), with SQLite and Postgres
  migrations and adapters. Test suites run on both.
- Review API (bearer token, off until set): list, get, update, and log a request on someone's behalf.
- `feedback-cli`: a fixed-URL wrapper for the review API that an agent can be allowed to run without
  broad network access.
- Optional twice-daily review routine prompt: investigate, open an issue per report, email the owner
  a decide list, build approved items, close the loop.
- Richer "fixed" email: fix or feature, 2 to 6 how-to steps, a help-page link limited to allowed
  origins, date in the app's time zone, support address.
- New-report email alerts to admins, delayed and claimed so each report alerts once.
- Retention: page counts 90 days, screenshots 180 days after close.
- Font embedding for screenshots, iOS pixel ratio handling, and a host CSRF header hook.

### Changed
- Closure notices and alerts use atomic claims, so concurrent sweeps never send twice.
- Screenshot keys are prefixed by organization. Page addresses keep IDs and remove tokens.
- Coding-agent hand-off text collapses reporter text to one line and marks it as data.

### Security
- Magic-byte image checks, same-origin writes, strict CSP and sandbox on served screenshots,
  constant-time token compare, CSV formula guard.
