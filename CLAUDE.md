# CLAUDE.md: Heardback

In-app feedback kit: client widget, server, admin, and a review routine. Node 22.5 or later, no npm dependencies. See `README.md`, `CONTRIBUTING.md` and `docs/GUIDE.md`.

## Commands

No install step.

- Tests: `npm test`.
- Demo app: `npm run demo`, then open http://localhost:3000.
- Fresh app: `npm start`; delete `data/` to start over.
- Agent porting guide: `npm run bundle` rebuilds `dist/PORTING-GUIDE.md` from the source. Run it after changing `client/`, `server/`, `migrations/`, `routine/` or `docs/GUIDE.md`, and commit the result.

## Pull requests

- Work on your own branch and open a draft pull request. The maintainer reviews and merges; never merge or push to `main`.
- Follow `CONTRIBUTING.md`: one change per pull request with a test where it fits, the strict content security policy (no inline scripts or styles), no new dependencies without an issue first, and a `CHANGELOG.md` line for anything a user would notice.
- Never commit secrets. `.dev.vars` is untracked; `.env` is not in `.gitignore`, so never stage a filled-in one. The `*.example` files hold placeholders only.
- `app/public/feedback.js`, `guides.js`, `recorder.js` and `feedback.css` are copies made by `npm run assets` (the Workers build step). Edit the originals in `client/`.

## Public copy

README, docs, release notes and UI text are public. Before changing them, follow the maintainer's public-copy rules: write counts as rounded-down floors (150+, not 172), check every fact against the current source, and say what the kit does, not how or why it was built. Plain American English.
