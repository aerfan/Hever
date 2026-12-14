# Contributing to Hever

Thanks for taking a look. Hever is a small, one-maintainer project, so the process is short.

## Before you start

- **Bugs:** open an issue with the bug template. Say what you did, what you expected and what happened. Demo mode (`node server/server.mjs --demo`) is the easiest place to reproduce.
- **Ideas and bigger changes:** open an issue first so we can agree on the shape before you write code. Read [PRODUCT.md](PRODUCT.md): the panel decides nothing, shows text on every state, and works one-handed on a phone.
- **Security problems:** don't open an issue. Follow [SECURITY.md](SECURITY.md).

## How changes land

`main` is protected. Nobody pushes to it directly, the maintainer included:

1. Fork the repo and make a branch (`fix/...`, `feat/...`, `docs/...`, `chore/...`).
2. Open a pull request against `main` and fill in the template.
3. The **Check** workflow must pass (`server` and `app` jobs). For a first-time contributor, a maintainer approves the workflow run first.
4. Review threads must be resolved. The maintainer squash-merges, so the PR title becomes the commit message: write it as one plain sentence about what changes.

## Running it locally

```sh
node server/server.mjs --demo        # panel with made-up data on http://127.0.0.1:47810
node scripts/contrast.mjs            # colour contrast, both themes
node reviewer/selftest.mjs && node builder/selftest.mjs && node brains/selftest.mjs
```

The server and page use no packages: Node 20.11+ is enough. The desktop app in `app/` needs Rust and the Tauri 2 prerequisites; see [app/README.md](app/README.md).

## Style

- Plain JavaScript modules (`.mjs`), no build step, no new dependencies without a reason in the PR.
- Interface text is short, plain English and says what happens next. Every state has text, not colour alone.
- Check the panel in both themes (Dark and Light) at a desktop width and at 390 px before you open the PR.
- Never commit personal settings or runtime data (`config.json`, `builder.config.json`, `*/data/`); they are git-ignored.

## License

By contributing you agree that your work is released under the [MIT License](LICENSE).
