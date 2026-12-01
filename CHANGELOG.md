# Changelog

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
