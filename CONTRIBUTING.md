# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Before you start

- **Questions and setup help:** use [Discussions](https://github.com/cbrock84/heardback/discussions).
- **Bugs and ideas:** open an issue with the template.
- **Security problems:** email security@chrisbrockllc.com. See [SECURITY.md](SECURITY.md).
- For anything larger than a small fix, open an issue first so we can agree on the approach.

## Working on the code

You need Node 22.5 or later. There are no npm dependencies to install.

```
npm test        # run the tests
npm run demo    # the standalone app in demo mode at http://localhost:3000
```

`npm start` needs no settings: open http://localhost:3000 and choose the admin password. Delete `data/` to start over.

## Pull requests

- Keep each pull request to one change, with a test where it fits.
- Keep the strict content security policy: no inline scripts or styles.
- Keep the kit dependency-free. Propose a new dependency in an issue first.
- Add a line to `CHANGELOG.md` for anything a user would notice.
- Use plain American English in copy and docs.

By contributing, you agree that your contribution is licensed under the MIT License.
