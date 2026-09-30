cd ~/Documents/vovipa
git branch -f backup-before-split main
git checkout -q --orphan history && git rm -r --cached -q .
c() { msg="$1"; shift; git add -- "$@" && git commit -q -m "$msg" && for i in 1 2 3 4 5; do git push -q -f origin HEAD:main && echo "pushed: $msg" && return 0; echo "  retrying..."; done; echo "FAILED: $msg"; return 1; }
c "Project setup: package, environment template and ignore rules" package.json package-lock.json .env.example .gitignore
c "Gemini Live relay server with Google Cloud credentials" server.js
c "Gemini Live client: session setup, resumption and tool responses" public/js/live-session.js
c "Microphone capture and audio playback" public/js/audio-io.js public/js/pcm-worklet.js
c "Patient profiles, voices and the aphasia prompt builder" public/js/profiles.js
c "Assessment tasks, cues, shared VOICE scripts and the Hint order" public/js/tasks.js
c "Evidence recorder and browser storage" public/js/evidence.js public/js/store.js
c "2D tunable avatar" public/js/avatar.js
c "3D patients in a clinic room: rig, expressions, seated pose, hair" public/js/avatar3d.js public/js/clinic.js public/js/hair.js public/js/characters.js public/models
c "Photo to 3D face transfer" public/js/face-transfer.js
c "Lip sync: transcript alignment, phonemes and trained models" public/js/lipsync.js public/js/lipsync-model.js public/js/g2p-en.js
c "Gemini Live Avatar video player" public/js/video-player.js
c "Web app: layout, styles and session UI" public/index.html public/styles.css public/js/app.js public/avatar-test.html
c "HeyGen LiveAvatar bridge" liveavatar.js
c "Patient speech pacing: longer word-finding pauses" speech-pacing.js
c "Guard against Gemini's medical disclaimer" disclaimer-guard.js
c "Vidu S2 bridge: photoreal patient, table objects, per-object movements" vidu.js
c "Hand tremor drawn over the Vidu video" public/js/hand-tremor.js
c "Tired voice before Vidu: slower, lower, softer" public/js/voice-fx.js
c "Maria's reference photos and 3D textures" assets public/characters scripts/maria
c "Unit tests" tests/unit
c "Mock Live server, visual and end-to-end tests" tests/mock-live-server.mjs tests/visual tests/e2e
c "Lip-sync benchmark, GRID tools and avatar measurement" tests/lipsync scripts/avatar-calibrate.mjs scripts/avatar-measure.mjs scripts/avatar-page.mjs scripts/face-measure.mjs scripts/fetch_grid_subset.py scripts/grid_frames.py scripts/remote_zip.py scripts/lipsync-sheet.mjs scripts/lipsync-sheet.py scripts/make-lipsync-corpus.sh scripts/tts-marks.swift scripts/contact-sheet.py
c "Rocketbox model download and visual test harness" scripts/fetch_rocketbox.py scripts/visual-test.mjs scripts/run-visual-tests.mjs
c "Vidu object-interaction and voice benchmarks" scripts/vidu-bench scripts/voice-bench
c "Test assets" public/test-assets
c "Lip-sync backup from 19 Oct" backups
c "Vidu object study and before/after clip" docs
c "README" README.md
[ -n "$(git status --porcelain)" ] && git add -A && git commit -q -m "Remaining files" && git push -q -f origin HEAD:main
git branch -M main && git branch -q -u origin/main && git status -sb | head -1 && git ls-files | wc -l && git log --oneline | wc -l
