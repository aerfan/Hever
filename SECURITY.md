# Security policy

Only the newest version on `main` gets security fixes.

## Report a problem

Please don't open a public issue. Use GitHub's [private report form](https://github.com/aerfan/Hever/security/advisories/new) (Security tab, "Report a vulnerability"). Say what an attacker can do, how to reproduce it, and which commit you used.

## What Hever protects against

- **Other computers.** The dashboard listens only on `127.0.0.1` and refuses any other host name.
- **Other websites.** It refuses requests from another origin and can't be put in a frame.
- **Unwanted commands.** The page can send only a fixed list of actions. Each one is checked, and nothing runs through a shell.
- **Changed tools.** AI commands, folders and logins can be set only in your local files, never from the page.
- **Strangers' pull requests.** Only authors in `trustedAuthors` are reviewed, and the AI tools get read-only access.

A way around any of these is in scope. An attacker who already runs programs as you on your computer is not.
