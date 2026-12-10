# Learned lip sync (saved 19 Oct 2026)

A full copy of the lab as it was on 19 Oct 2026, before the lip sync was put back to
the 17 Oct version (the last version tested in a live session). It holds the mouth
motion learned from real speakers (GRID videos) and the transcript-aligned timeline
that feeds it.

- `public/`, `server.js`, `tests/`, `scripts/`, `README.md`, `package.json`: the whole app on 19 Oct.
- `removed-from-public-js/`: mouth-model.js, mouth-motion.js, mouth-retarget.js (only the learned motion used them).
- `removed-tests/app-lipsync.json`: the visual test for the learned motion.

To bring it back, copy `public/js/app.js`, `avatar3d.js`, `lipsync.js` and the three
mouth-*.js files from here into `public/js/`, and the two learned-mouth unit tests
from `tests/unit/lipsync.test.mjs`.
