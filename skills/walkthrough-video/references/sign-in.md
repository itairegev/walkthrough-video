# Sign-in

Never film a login screen. The scripts start the browser with the saved session, but they cannot
tell that it still works, so this is your job:

- Make the first step a `goto` to a page inside the app.
- After `render`, check that no contact-sheet cell shows a sign-in screen. If one does, run `login`
  again, then `rehearse`, `record` and `render`.

Use a demo or seed account, not a real one.

## Step file

```
"auth": { "storageState": ".walkthrough/auth.json" }
```

The path is relative to the project folder (the folder that contains `walkthroughs/`). `rehearse`
and `record` load it, and stop with `USAGE` when the file does not exist or is not a saved session.

## Sign in by hand

`login` opens a visible browser. It needs a terminal that can read Enter, so ask the developer to
run it in their own terminal, with the app running:

```sh
node scripts/cli.mjs login <file>
```

They sign in, then press Enter in the terminal (or close the window). The step file must already be
valid and have `auth.storageState` with a path inside `.walkthrough/`. The smallest such file, to
save under `walkthroughs/` and extend later:

```json
{
  "title": "Sign in",
  "baseUrl": "http://localhost:3000",
  "auth": { "storageState": ".walkthrough/auth.json" },
  "sections": [
    { "title": "Sign in", "steps": [ { "id": "open", "action": "goto", "url": "/", "label": "Open the app" } ] }
  ]
}
```

What is saved:

- Cookies for the host of `baseUrl` and its parent domains, and `localStorage` of the origin of
  `baseUrl`. Nothing from other sites.
- Not `sessionStorage` and not IndexedDB. An app that keeps its session there starts signed out.
- The file is readable by its owner only (mode 0600), and `.walkthrough/` ignores itself in git.
  `login`, `rehearse`, `record` and `render` rewrite `.walkthrough/.gitignore` as `*` on every run,
  so edits to that file are lost.

## Use an existing end-to-end test session

If the project's tests already produce a Playwright storage state file, point at it:

```
"auth": { "storageState": "e2e/.auth/user.json" }
```

It is loaded as it is, with no filtering. Check that it belongs to a test account and that git
ignores it.

## Inspect behind a sign-in

```sh
node scripts/cli.mjs inspect <url> --auth .walkthrough/auth.json
```

Here the `--auth` path is relative to the current directory, not to the project folder.

## Never

- Do not type a password in a step: the step file is committed and the screen is filmed.
- Do not commit a session file, print its contents or copy it elsewhere.
- When a session has expired, run `login` again.
