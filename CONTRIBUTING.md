# Contributing to Hever

- **Found a bug?** Open an issue with the bug template.
- **Have an idea?** Open an issue first, so we can agree on it before you write code.
- **Found a security problem?** Don't open an issue. Follow [SECURITY.md](SECURITY.md).

## Make a change

1. Fork the repo and make a branch.
2. Make your change. Run the demo to see it: `node server/server.mjs --demo`, then open http://127.0.0.1:47810.
3. Run the tests for the part you changed:

   ```bash
   node reviewer/selftest.mjs
   node server/panel.selftest.mjs
   node core/route.selftest.mjs
   ```

   [check.yml](.github/workflows/check.yml) lists all of them. GitHub runs them on your pull request.
4. Open a pull request against `main`. Nobody pushes to `main` directly.

## Rules

- Plain JavaScript (`.mjs`). No packages and no build step.
- Write short, plain English in the page and the docs.
- Every state shows text, not only a colour. Check the page in both dark and light.
- Add a test for new behaviour, and a line in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.
- Never commit your own settings or data. They belong in `~/.hever`.
- Never rename the `pitwall-reviewer` and `pitwall-run` markers in `reviewer/plan.mjs`. Reviews already on GitHub carry them, and Hever finds its own reviews by them.

By contributing you agree that your work is released under the [MIT License](LICENSE).
