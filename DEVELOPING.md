# Recording Level · development

| File | |
|---|---|
| `manifest.json` | id `com.juanbru.recordinglevel`, version |
| `index.html` | the page, including the knob SVG |
| `logic.js` | DOM-free logic (meter scale, advice, preamp reading, trim), tested with `Luna.MockEngine` |
| `main.js` | UI: strips, knob, measuring, Apollo / other-interface mode |
| `strings.js`, `i18n.js` | UI texts in 7 languages |
| `icon.png` | 1024 px icon, made from `icon.svg` |
| `vendor/luna.global.js` | `@uaudio/luna-builder-sdk` 3.1.3 |

```sh
npm install
npm test                 # tests, no LUNA needed
npx ua-builder serve     # http://localhost:8790/ (with LUNA running)
npx ua-builder pack      # builds recording-level.lunaaddon
```

When bumping the version, also update `?v=` on the `<script>` tags in `index.html` (stops LUNA using a cached copy).

## Releasing a version

1. Bump `manifest.json`, `package.json` and `?v=` in `index.html`.
2. `npm test` and `npx ua-builder pack`.
3. `git commit`, `git tag -a vX.Y.Z`, `git push origin main vX.Y.Z`.
4. `gh release create vX.Y.Z recording-level.lunaaddon --title "Recording Level X.Y.Z" --notes "…"`. UA Universe serves the latest release, and its listing text comes from the README at that release's tag.

## Notes

- The Apollo preamp gain is read (never written) from the track's `apollo_data` property, which LUNA only returns when the path is requested with `?access=true`; `apollo_data_count` increases on every change.
- LUNA's track meter is not linear: `METER_TABLE` in `logic.js` holds the points measured in LUNA 3.1.2 with tones of known level.
- Apollo mode is chosen when a track actually returns Console data (`sessionHasApollo`), not only when LUNA flags it as having a preamp.

## What is saved where

- **Settings** (`target`, `countIn`, `duration`, `lang`, `range.<input name>`, and `tourSeen` once the tutorial is closed): `localStorage` (`<id>.<key>`), read when the page opens, and a copy in LUNA as one record `prefs` in `luna.storage.context('<id>')` (SDK 3.1.3), which survives an update of the add-on; `localStorage` need not. On connect, values in LUNA that are missing or different here are copied to `localStorage` and the page reloads once to apply them; keys only found here are sent to LUNA. A key changed in the page before it connected keeps its new value. Changes are written to LUNA 300 ms later, and at once on `pagehide`. Per-track `include.<track id>` stays in `localStorage` only.
- The manifest sets `unload_on_close`: since LUNA 3.1.3 a closed window Add On is unloaded unless it says `false`.
