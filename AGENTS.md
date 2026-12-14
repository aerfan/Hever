# Working on Hever

Read this before you change Hever, whether you are a person or a coding agent. CONTRIBUTING.md has the setup and the checks.

## Think a feature through before you build it

Hever is public. Other people run it with their own repositories, CI systems, brains and machines, so a feature that only fits one setup is a bug for everyone else. Before you write code for a feature:

1. **Find the best experience, not the first one that works.** Decide what the person sees and does. Show only what matters for the choice they made. For example, a method picker shows only the picked method's own box, never every box at once.
2. **Look for the universal way.** List the other ways people solve the same problem (other CI systems, other git hosts, other operating systems) and support the common ones, or leave a clean place to add them. Prefer a generic building block that any brain can use (for example a catalog field described in `docs/state-schema.md`) over a special case in the page.
3. **Keep it safe by default.** The panel can be reached from other devices. Nothing the panel sends may run a program or a shell command on the PC. Anything that runs on the PC is set only in a local config file, run with an argument list and no shell, with a timeout, and refused by both the server and the brain when the panel tries to set it.
4. **Write the design down first.** Before coding, write a few lines: the options, the fields and their defaults, and the security limits. Check them against the three points above. Put the result in the PR body.

## Checks

- Every selftest in `.github/workflows/check.yml` must pass. Add tests for the behaviour you add, including what must be refused.
- Check a page change in the demo (`node server/server.mjs --demo`, then open http://127.0.0.1:47810) at a computer width (1440) and a phone width (390).
- A change to what a brain sends or accepts also updates `docs/state-schema.md`.
- Add a CHANGELOG entry for anything a user would notice.
