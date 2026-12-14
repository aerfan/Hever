# Security policy

## Supported versions

Only the latest release gets security fixes. Update to it before reporting.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately instead:

- Use GitHub's [private vulnerability reporting](https://github.com/suv0/pitwall/security/advisories/new) (Security tab, "Report a vulnerability"), or
- email me@suvo.me with "Hever security" in the subject.

Include what an attacker can do, the steps to reproduce, and the version or commit. You'll get a reply within 7 days. Once a fix is out, the advisory is published and you're credited unless you'd rather not be.

## What's in scope

The panel is designed to run on `127.0.0.1` and, optionally, on the owner's Tailscale address. The [Security model](README.md#security-model) in the README lists what it defends against: other hosts and origins, framing, any command outside the whitelisted verbs, and phone callers who aren't the owner. A way around any of those is in scope.

Out of scope: problems that need an attacker who already runs code as you on your PC, and anything in a brain command you wrote yourself.
