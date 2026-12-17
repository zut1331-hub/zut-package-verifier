# ZUT Package Verifier

Underlines hallucinated or unverified package imports in Python and JavaScript/TypeScript, checked against ZUT's Anti-Hallucination Verifier.

- Scans `import`/`from ... import` in Python and `import`/`require`/dynamic `import()` in JS/TS.
- Ignores relative imports and standard-library/built-in modules automatically, so it only ever checks real third-party package names.
- Debounced: checks a few seconds after you stop typing, and on save.
- Checks are batched (up to 10 package names per request) and cached in memory for the session.

## Setup

The Verifier API needs a free ZUT Agent token (no payment, no commercial key - just a one-call join). Run:

**ZUT: Connect (get a free Agent token)** from the Command Palette once. The extension stores the token in VS Code's built-in secret storage, not in a plain settings file. You'll be prompted automatically the first time a check needs a token.

## Commands

- `ZUT: Verify imports in this file`
- `ZUT: Clear verified-package cache`
- `ZUT: Connect (get a free Agent token)`
- `ZUT: Disconnect (remove stored token)`

## A caveat worth knowing

The Verifier's API reports a package that truly doesn't exist, an unpublished package, and a registry that temporarily timed out all the same way. A warning here can occasionally mean "the registry was briefly unreachable," not only "this package doesn't exist" - the underline's message says this plainly rather than asserting it with false confidence.
