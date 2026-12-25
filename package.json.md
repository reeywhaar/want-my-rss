# Notes on package.json

## Overrides

All for security advisories in `web-ext`'s dependencies. Each forces a newer major than the parent asks
for. Drop one when its parent asks for a fixed version itself (`npm ls <package> --all`).

- `css-what` 8: advisories in 6.x, used by `cheerio` under `addons-linter`.
- `multimatch` → `minimatch` 11: advisories in 10.x.
- `parse5` 8, with `parse5-htmlparser2-tree-adapter` and `parse5-parser-stream` 8 to match: advisory
  in 7.x, used by `cheerio`.

These are ES modules only, so Node 20.19+ is needed (CI runs 26).

`domutils` is not overridden: 4.x breaks `web-ext lint` (`adapter.isTag is not a function`). So
`npm audit` still reports it until `cheerio` moves to it.

After changing any of these, `npm run webext:lint` must still work, and still report an inline and a
remote `<script>` in an HTML file.

## Odd but fine

- `version` isn't used: the extension's version is in `ext/manifest.json`.
- `main` (`index.js`, which doesn't exist) and `description` are leftovers from `npm init`.
- `license` says ISC, but `LICENSE` is BSD 3-Clause.
- Scripts run through `env-cmd --silent` to load `.env` if there is one (e.g.
  `WEB_EXT_FIREFOX_PROFILE`), and run without it in CI.
