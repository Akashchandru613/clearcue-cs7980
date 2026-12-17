# Clearcue: a virtual patient with aphasia, live

The VOICE Live Lab: a standalone sandbox for trying **Gemini 3.8 Live** with a VOICE-style virtual patient. It recreates the VOICE session loop: patient profile → spoken conversation → avatar speech, expression and motion → task sections with cueing → separately recorded evidence → feedback. It does this without touching `voice-sim-app` or `voicesim-unity`.

The patient can be shown in five ways:
- a **photoreal Vidu S2 patient** animated from one photo, lip-synced to Gemini's voice, who picks up the real objects on her table with a slow, trembling hand (see [Vidu S2](#vidu-s2-photoreal-from-one-image));
- a **rigged 3D patient** (Ben, Maria, a face built from a photo, or your own GLB), seated at a therapy table in a **speech-therapy clinic room**;
- a **photoreal HeyGen LiveAvatar**, lip-synced to Gemini's own voice (see [HeyGen LiveAvatar](#heygen-liveavatar-photoreal));
- a **2D tunable avatar**;
- Google's **Gemini Live Avatar** video.

This is for exploration only. The sample patients are not clinically validated, and the feedback dimensions are illustrative, not a VOICE rubric. It does not modify any VOICE repository.

## Quick start

From the project folder:

```bash
npm install           # first time only
npm run fetch-models  # first time only: downloads the Rocketbox 3D patients (~170 MB, converted to ~25 MB)
cp .env.example .env  # first time only; then add credentials (see below)
npm start
```

Open **http://localhost:8787** in **Chrome**, allow the microphone, and wear headphones so the patient does not hear itself. Pick a patient and select **Start session**. On laptop speakers, keep **Session → Close the mic while the patient talks** on (the default); otherwise the mic hears the patient and Gemini cuts its own reply short.

Credentials stay in `.env` on your machine. The browser connects to the local server (`/live`), and the server relays to Google, the same pattern VOICE uses, where the browser never holds provider keys. `fetch-models` needs Python 3 with Pillow and numpy.

## The 3D patients

| | |
| :--- | :--- |
| Models | [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox) (MIT): **Ben** = `Male_Adult_03`, **Maria** = `Female_Adult_02`. See `public/models/rocketbox/README.md`. |
| Scene | **Clinic** (default): the patient sits in a chair at a therapy table. On the table: number cards 1–10, picture cards (apple, key, cup), a yes/no card, an alphabet board, an AAC tablet, an assessment score sheet on a clipboard, a stopwatch, coloured blocks, a mug and tissues. On the wall: a communication board, a "How do you feel?" scale, a "Today is" orientation board, a clock, a shelf of therapy binders and a window. Built from primitives and canvas-drawn textures (`public/js/clinic.js`), no downloads. **Studio** is the old standing pose on a plain backdrop. |
| Posture | Seated, leaning in slightly, left forearm on the table; the right hand rests curled near the edge and the right shoulder sits lower (right-sided weakness after a left-hemisphere stroke). The pose is solved from the skeleton at load time, so it also works for photo characters and GLBs with standard bone names. |
| Maria's look | Styled after the reference photos in `assets/maria-reference/`: the front photo painted onto her face (face-transfer.js), her outfit recoloured to a sage cardigan, cream top, charcoal trousers and taupe shoes, grey hair and brows, and a layered grey bob built around her head at load time (`public/js/hair.js`). Her resting face shows a slight right-sided droop and heavy eyelids, and she holds eye contact less. Rebuild the textures with `sh scripts/maria/build.sh`. |
| Face rig | 52 ARKit blendshapes, 48 FACS action units, 15 Oculus visemes (HeadBox, Volonte et al. 2022), 81 bones |
| Expressions | VOICE `emotionCode` 0–9 → FACS combinations: positive = AU6+12+25 (Duchenne smile); sadness = AU1+4+15+17; anger = AU4+5+7+23+24; pain = AU4+6/7+9/10+41 (PSPI-style); plus head pose per emotion and tears for code 9 |
| Motion | VOICE `motionCode` 0–9 → nods, shakes, confused tilt and shrug, struggling, tap-table bob. Neck, head, spine and clavicles are driven in world space; idle breathing and sway run underneath. |
| Lip sync | Visemes from the audio **aligned to Gemini's transcript**, so the lips close for m/b/p and not n/d/t. Details in [Lip sync](#lip-sync). Brows and head also move on stressed syllables. |
| Presence | Blinks (faster while processing), saccades with tunable eye contact, back-channel nods while the learner talks, and a processing look while waiting |
| Tuning | **Avatar** tab: scene (clinic or studio), framing (across the table, close-up, head and shoulders, upper body), lighting, backdrop, lip sync, timing, blinks and gaze, motion, and an expression editor that can use any of the model's shapes (weights up to 1.5) |

**Create a 3D patient from a photo** (Avatar tab):
1. MediaPipe Face Landmarker finds the face in the photo. It runs locally in the browser; the photo is not uploaded anywhere.
2. The photo is warped onto the head texture of a rigged base body (woman or man) using matching landmarks on a render of the 3D head.
3. Detail transfer applies the photo's features without its lighting. Skin tone on the neck, ears and hands is matched to the photo, and the hair is recoloured.

The result keeps every expression and the lip sync. Photos and characters are stored only in this browser (IndexedDB). Use a front-facing, evenly lit photo, and only faces you have permission to use.

**Use your own 3D model:** upload a `.glb` with ARKit blendshape names, for example VOICE's Unity patients exported with UnityGLTF. Morph targets named `viseme_aa` … drive lip sync when present.

## Lip sync

The patient's mouth follows what is being said, not just how loud it is. The 2D avatar uses the same timeline.

> Since 19 Oct the app runs the 17 Oct lip sync (transcript-aligned visemes). The mouth movement learned from real speakers, described further down, is saved with its files and tests in `backups/2026-10-19-learned-lipsync/` (see its README to bring it back).

1. **Audio analysis ahead of playback.** Every audio chunk from Gemini is analysed before it plays, into 10 ms frames stamped with the time the listener will hear them. Each frame records:
   - loudness;
   - voicing;
   - spectral balance;
   - formants, normalised to the voice.
2. **Transcript alignment.** Gemini's output transcription is converted to phonemes (`g2p-en.js`), then force-aligned to the frames as the audio streams in (`lipsync.js`). The aligner is a small HMM with one trained model per phoneme part plus typical durations (`lipsync-model.js`). Because the words are known, the shapes are right where audio alone cannot tell sounds apart:
   - the lips close for **m, b, p** but not **n, d, t**;
   - the teeth meet the lip for **f, v**;
   - the lips round for **oo, w** and push forward for **sh, ch**.
3. **Timing.**
   - The avatar reads the timeline at the audio the listener is hearing (`AudioContext.getOutputTimestamp`), so output latency is included.
   - Lips lead the sound by 40 ms. Closures start 25 ms early and hold until the sound releases them.
   - While the lips are closed or touching the teeth, the opening shapes fade so no gap shows.
4. **Without a transcript**, or for audio that arrives before its transcript, the shapes come from the audio alone. The same models give a probability-weighted mix of shapes, so an unclear closure shows half-closed lips instead of a wrong closure.
5. **Mouth movement learned from real speakers** (3D patients, the default). Instead of switching between 15 artist-made visemes, the mouth reproduces how real people's lips and jaw move:
   - **Data:** videos of 4 speakers from the [GRID audio-visual corpus](https://zenodo.org/records/3625687) (CC BY 4.0, Cooke, Barker, Cunningham & Shao 2006), 280 sentences. MediaPipe Face Landmarker measured the lip gap, mouth width, jaw, pucker and so on in every frame. The sounds were aligned to the audio with the same aligner.
   - **Model:** a ridge regression from the sounds within ±120 ms of each moment to those measurements (`mouth-model.js`). It learns timing and coarticulation from people: rounding starts before "oo", the jaw stays open through "t" and "s", and real conversational mouths open much less than visemes do.
   - **Retargeting:** for every frame, a small least-squares fit finds the mix of the face's own FACS mouth shapes (jaw drop, lips part, puckerer, funneler, lower-lip depressor) that reproduces those measurements on this face (`mouth-motion.js`). How each shape shows up was measured by rendering and tracking the patients (`mouth-retarget.js`).
   - **Contacts:** the transcript still decides lip closure for m/b/p and lip-to-teeth contact for f/v.

**Avatar → Lip sync** settings (shared by both avatars):

| Setting | Default | What it does |
| :--- | :--- | :--- |
| Mouth movement (3D) | learned | **Learned from real speakers**, or **the model's visemes** to compare. Uploaded GLB models without FACS shapes always use visemes. |
| Articulation (3D) | 100% | Scales the learned movement, for a patient who mumbles or over-articulates |
| Use the transcript for mouth shapes | on | Turn off to compare with audio-only lip sync |
| Wait for the transcript, at most | 2.0 s | Holds the start of a reply until its first transcript arrives. No delay when the transcript is on time. After a reply with no transcript at all, later replies stop waiting until one arrives again. Each wait is logged as `lip_sync_wait` in the evidence. |
| Lookahead (playback buffer) | 150 ms | How far analysis runs ahead of playback. Previously 60 ms. Covers transcripts up to about one chunk late and network jitter. |
| Lips lead the sound by | 40 ms | Anticipation |
| Audio output delay | 0 ms | Raise this for Bluetooth headphones if the lips move before you hear the sound |
| **Play sample: Maria / Ben** | | Plays a recorded Gemini reply through the same pipeline, without a session. Maria's transcript arrived on time; Ben's came about 1.7 s late. |

**Gemini's transcript timing varies** (measured 16 October 2026, `gemini-3.8-live` on Agent Platform):
- Usually it arrives in pieces of about 3–4 words, once per second, together with or slightly before the audio for those words.
- In some sessions it lagged the audio by about 1.7 s.
- Occasionally a reply came with no transcript at all.

This is why the wait setting exists and why the audio-only path is kept.

**Accuracy**, on 240 synthetic clips with known word timings (30 sentences, 8 voices). Clips were streamed like Gemini, and accuracy was measured on what was on screen:

| | Word-start error (median / 90th percentile) | Lips closed for words starting with m/b/p | Closed lips during other words |
| :--- | :--- | :--- | :--- |
| Sentences the model was not trained on | 17 / 57 ms | 98% | 1% |
| Voices the model was not trained on | 16–27 / 73–89 ms | 95–97% | 1–2% |

On those clips, without the transcript:
- the kind of mouth shape (closed, teeth, tongue, open, spread, round) matches the transcript-aligned one on about 54% of frames;
- closed lips are rare without the transcript (under 5% of frames on Maria's clip in the unit test), so a closure is seldom shown on the wrong word.

**Mouth movement against real speakers.** Maria said 32 GRID sentences that were kept out of training, using their audio and transcript. Her rendered face and the real speaker's video were measured with the same MediaPipe tracker. The table shows the correlation of each measurement over time (median per sentence; 1 = moves exactly like the person). In brackets: how much she moves compared with the person.

| | Lip gap | Mouth width | Jaw | Pucker | Funnel | Lip press |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| The model's visemes | 0.52 (0.9×) | 0.46 | 0.49 | 0.41 (0.2×) | 0.40 | 0.16 (4.2×) |
| Learned from real speakers | 0.62 (0.7×) | 0.64 | 0.56 | 0.47 (1.3×) | 0.46 | 0.35 |

What changed:
- The visemes barely round the lips, press them far too hard, and gape on sounds where people only part their lips.
- Predicting from the sounds alone tops out at about 0.72 for the lip gap on these held-out sentences. That ceiling is set by how differently people talk.
- **Retargeting** is part of the gap between 0.72 and Maria's 0.62. Retargeting means translating human mouth measurements onto Maria's own face shapes.
- **Tracker differences** are another part: MediaPipe reads a rendered face less reliably than a real one.

`scripts/lipsync-sheet.mjs` makes a side-by-side picture of the speaker, the visemes and the learned motion for any GRID sentence.

**Rebuilding the learned model** needs about 300 MB of GRID data (6 speakers' clips), downloaded with HTTP range requests so the full 16 GB archive is never fetched:

```bash
python3 -I scripts/fetch_grid_subset.py     # → .cache/grid.nosync (".nosync" keeps it out of iCloud Drive)
python3 scripts/grid_frames.py               # video → frames (OpenCV)
node scripts/face-measure.mjs .cache/grid.nosync/frames .cache/grid.nosync/face
node tests/lipsync/human-mouth.mjs           # per-sound mouth shapes and timing of real speakers
node tests/lipsync/train-mouth.mjs --holdout # leave-one-speaker-out check; without --holdout writes public/js/mouth-model.js
node scripts/avatar-calibrate.mjs            # how each FACS mouth shape shows up on Maria and Ben → public/js/mouth-retarget.js
node scripts/avatar-measure.mjs .cache/grid.nosync/avatar-face/learned --per-talker=8   # add --mouth=visemes for the old shapes
node tests/lipsync/compare-avatar.mjs visemes learned
```

## Avatar modes and credentials

| | 3D patient / 2D avatar | Gemini Live Avatar |
| :--- | :--- | :--- |
| Output | `AUDIO` (24 kHz PCM); this app animates the face | `VIDEO` (fragmented MP4, H.264 + AAC, 704×1280 at 24 fps), rendered by Google |
| Works with | Gemini API key, or Google Cloud | Google Cloud Agent Platform only |
| Control | Everything, through VOICE's emotion and motion codes | Avatar name or allowlisted custom image, voice, prompt, framing |

To use Google Cloud (required for Live Avatar):
1. Fill `GOOGLE_CLOUD_PROJECT` (the project ID) and `GOOGLE_CLOUD_LOCATION` in `.env`.
2. Provide credentials, using one of:
   - `GOOGLE_CLOUD_API_KEY`: an API key restricted to **Agent Platform API** and **bound to a service account** that has the **Agent Platform User** role (formerly Vertex AI User). Plain keys are rejected with "API keys are not supported by this API".
   - `GOOGLE_CLOUD_ACCESS_TOKEN`: from `gcloud auth print-access-token`, valid about 1 hour. The server re-reads `.env`, so a fresh token needs no restart.
   - Application Default Credentials (`gcloud auth application-default login`).
3. Restart the server and check **Session → Check API key**.

## HeyGen LiveAvatar (photoreal)

Avatar mode **HeyGen LiveAvatar** keeps Gemini as the patient (prompt, aphasia behaviour, voice, 0–9 codes, evidence) and lets [LiveAvatar](https://docs.liveavatar.com) render a photoreal face for it, in LiveAvatar's avatar-only **LITE** mode:

1. The page asks the server for a LiveAvatar session (`/api/liveavatar/session`): `POST /v1/sessions/token` with `mode: "LITE"` and the patient's `avatar_id`, then `POST /v1/sessions/start`, which returns a LiveKit room and a websocket.
2. The `/live` relay copies Gemini's reply audio (24 kHz PCM16, which is LiveAvatar's format) into that websocket as `agent.speak` chunks: it holds 0.7 s before a reply starts, then sends 0.4 s chunks, closes each reply with `agent.speak_end`, and sends `agent.interrupt` on barge-in. With 0.32 s chunks and no cushion, LiveAvatar paused mid-word and clipped the first syllable. The relay also drops a reply that turns into a steady "aaah" before more of it reaches the avatar.
3. The page joins the LiveKit room and plays the avatar's video and voice; it does not play Gemini's raw audio. `agent.speak_started` / `agent.speak_ended` drive the speaking state (and close the mic on speakers).
4. LiveAvatar sometimes drops the websocket in the middle of a reply: close 1006, no reason, at a random point, most often in long replies such as counting to ten (in sandbox replays of recorded replies, about half of the counting replies). The avatar then stops mid-word and stays silent while the transcript goes on. The session itself survives, so the relay reopens the same `ws_url` (about 0.4 s) and resends the reply from 0.4 s before where the avatar had got to; the page sees one uninterrupted reply (evidence event `liveavatar_reconnected`). LiveAvatar also sometimes ends an utterance by itself while audio is still arriving; that is kept as one reply too. Each reply's timing is logged (`reply timing: …`: audio from Gemini, chunks sent, lowest lead, the avatar's events).

Setup: add `LIVEAVATAR_API_KEY` to `.env` (developer key from [app.liveavatar.com/developers](https://app.liveavatar.com/developers)), run `npm install livekit-client`, then in the Avatar tab pick an avatar per patient. **Sandbox** gives free one-minute sessions with LiveAvatar's stock sandbox avatar. **Create from Maria's reference photo** makes a HeyGen photo avatar from `assets/maria-reference/liveavatar-9x16.jpg` (her front photo at 1080×1920, LiveAvatar's required format) (`POST /v1-alpha/avatars/image`; needs a custom-avatar slot on the plan, and only for faces you have the right to use). Cost: 1 LiveAvatar credit per minute plus Gemini usage. The LiveAvatar face takes its expression from the avatar's footage and the voice; LITE mode has no expression control, so pick a stock person's **(Sad)** variant (the picker lists them first and offers the swap). Seated avatars are landscape video; **Fullbody** ones are portrait and are zoomed onto the face and chest (Avatar tab: video zoom and offset). The 0–9 codes are still logged.

To check what an avatar actually said, `POST /api/transcribe` with a WAV (`{audio: base64}`) returns a verbatim transcript (gemini-3.8-flash). Measured on 26 Oct in the sandbox: transcript "One... uh... two... uh... four...?", Gemini's audio "One, uh, two, uh, four.", the avatar's audio "One uh two uh four".

## Vidu S2 (photoreal, from one image)

Avatar mode **Vidu S2** works like the HeyGen mode: Gemini stays the patient (prompt, aphasia behaviour, voice, 0–9 codes, evidence), and [Vidu S2-Avatar, Component Edition](https://platform.vidu.com/vidu-stream/doc/s2-avatar/component/introduction) animates **one image** of the patient, lip-synced to Gemini's voice (`vidu.js`):

1. The page asks the server for a session (`/api/vidu/session`) with the patient's image: one uploaded in the Avatar tab (stored in this browser), or Maria's reference photo. The server calls `POST /live/s_avatar/component` with that image and a Vidu-managed Aliyun RTC channel.
2. The server opens Vidu's control websocket and sends `conn_init` (retried while Vidu answers `NOT_READY`). The page joins the RTC channel with the returned credentials (Aliyun Web SDK 7.1.9, loaded from g.alicdn.com) and only watches; it publishes nothing.
3. The `/live` relay sends Gemini's reply audio to Vidu as raw 24 kHz PCM frames of 100 ms (Gemini's own format, so no conversion), the patient's transcript as `output_transcription`, and `audio_interrupted` on barge-in. With the Avatar-tab options on, it also sends the student's words as `input_transcription` (so Vidu can match actions such as "pick up the cup") and each `set_patient_state` call as a short instruction ("sad face, eyes glistening, gaze lowered").
4. Vidu ends a session about 18 s after its control socket drops (`close_reason: client_reconnect_timeout` in `GET /live/v1/lives`; two of the first four real sessions ended this way, 13 Nov). The bridge reopens a dropped socket at once on the same session (up to 4 attempts, about 3 s each) and sends the audio that arrived meanwhile; the page only sees the session end if Vidu will not take it back.
5. Vidu sends no speaking events, so the relay estimates them: speaking starts a set delay after the first frame (**The character starts speaking after**, 1.0 s by default) and ends once the reply's audio has played. The mic gate and speaking state use these.

Setup: add `VIDU_API_KEY` to `.env` (from [platform.vidu.com/api-keys](https://platform.vidu.com/api-keys); for a China account also `VIDU_HOST=api.vidu.cn`). Choose **Vidu S2** in the Avatar tab. Cost: 1 Vidu credit per second while the character is live, and a session needs at least 45 credits to start. Model: `vidu-s2` (latest, beta) or `vidu-s1` (stable).

**Objects on the table.** When a picture is uploaded in Vidu mode, Gemini (vision, `/api/vidu/scene`) lists the separate objects on the table with their boxes; the page cuts each one out of the picture and stores it with the patient (Avatar tab, "On the table", each can be switched off). The patient's prompt then lists exactly those objects with where each one is: her side (five zones from far right to far left; the picture faces her, so they are mirrored), how near (close to her, mid-table, front edge by the clinician), what it is next to (from the vision model, e.g. "lying on the clipboard"), and which side the clinician sees it on. She answers "what is on the table" and "where is the cup" from it (14 of 14 right in a text probe, including "the thing on your far right" → the tissue box). Names in her calls are matched loosely (Gemini once wrote "hand_sanitizer bottle"). She also gets a `handle_object` tool whose `object` is an enum of them (`pick_up`, `put_down`, `point_at`, `hand_over`, and `take_one` for one tissue from the tissue box or one pen from the pen holder). She uses it when asked for something on the table, and asks where anything else is ("Phone...? No... phone... here."): 12 of 12 right in a text probe on 13 Nov, including "your coffee" → the paper cup.

**How she handles them.** Each action is described to Vidu as her own movement of the real object in the picture (`objectMotion` in `vidu.js`), one at a time:
- **Hand and reach:** her good left hand reaches across her body for things on her weak right side. For the far end of that side, she first drags the object toward herself.
- **Grip:** each kind of object has its own (`objectHandling` in `profiles.js`): a pen is pinched, a cup or bottle has the hand wrapped round it, a clipboard is gripped by its edge, a stethoscope is lifted by its tubing.
- **What it rests on:** she lifts the pen *off the clipboard*, and the clipboard stays where it is, without the pen.
- **Putting it back:** each pick-up ends with the object set back on exactly the spot it came from. Vidu plays a movement as a short clip and returns her to rest by itself; a separate put-down, or an object set down somewhere new, made Vidu draw a second copy. So `put_down` sends no movement.

The old method, giving Vidu a cut-out picture of the object (`prompt_operation`), is still in the Avatar tab but not recommended: Vidu uses it to restyle the picture, not to animate a grasp.

A recorded bench (`scripts/vidu-bench/`) measured this:

| Method | Real cup picked up | Duplicate cups |
|---|---|---|
| Object picture | 0 of 3 (an oversized phantom cup appeared instead) | 3 of 3 |
| Her own movement, described | 3 of 3, left hand | 1 of 3 |

The per-object texts then fixed a pen that had appeared in her hand from nowhere: she now reaches across, pinches it off the clipboard, and the clipboard is left empty. Method, results and the before/after clip: `docs/Vidu_Object_Interaction_Study.md`, `docs/Vidu_Pickup_Before_After.mp4`.

**The picture card on her table (object naming).** Maria's default Vidu photo (`assets/maria-reference/vidu-table-card.jpg`) has a blank white tent card standing in front of her, and its objects ship with it (`vidu-table-card.scene.json`, served at `/api/vidu/reference/maria/scene`), so the default photo has a table too. In the naming task, each item's picture is not dropped over the stage. It is drawn onto that card's front face in the video, in perspective (`public/js/table-card.js`: a projective map onto the face's four corners, drawn as affine triangles and multiplied onto the paper). Then:
1. The page asks the bridge for her look (`look_at`, `ViduBridge.lookAt`). She leans forward a little and looks at the picture for about four seconds without touching the card, then sits back up. Gemini is told to stay quiet meanwhile and never moves the card itself: it is not in her `handle_object` enum, and the bridge refuses it.
2. Vidu starts a movement 4–10 s after the text, so the page does not go by the clock. It watches her head in the video (the scene file marks it), against how it looked when the item came. Once she has leaned in and sat back up, Gemini is asked to name the picture the way her profile names things. Fallbacks: still bent over it 8 s on, or no lean seen 15 s after the look started, and she names it anyway. With no head marked (an uploaded photo), it goes by the clock (11 s).
3. The page also watches the card's face. Should Vidu move the card anyway, the picture leaves it until the card stands on its spot again.

The first version had her pick the card up, look at it and put it back. On Vidu (2 Dec, two sessions) it was unreliable: once she froze holding the card up while Vidu drew a second card on its spot. With the lean (3 Dec), the page saw her lean in 4.8 s after the picture appeared, and she named it at 12 s ("sh... sh... shirt... sh-irt..."); the card never moved.

**Show card again** repeats the look. A card found in an uploaded photo (an object named "…card") is used the same way: its face is flood-filled from the photo's pixels. With no card, or in the other avatar modes, the picture card appears over the stage as before. An uploaded photo replaces the default one: remove it in the Avatar tab to get the table card back.

**Hand tremor.** Vidu does not render a tremor from text: the held cup moved about 0.5% of its height. So the page draws one (`public/js/hand-tremor.js`):
- MediaPipe's hand landmarker finds her left hand in the video, and a WebGL layer shakes that hand and what it holds at 4.6–5.8 Hz, with the rest of the picture untouched.
- It runs from the reach until the object is back down, and while the hand moves, but not while it rests.
- Avatar tab: on or off, and its size.

**Tired voice.** Her audio is made slower, lower, softer and less crisp before it reaches Vidu, which lip-syncs to it (`public/js/voice-fx.js`). The default 1.5× is 89.5% speed (about 1.8 semitones lower), −9 dB above 3.5 kHz and −3 dB overall. On 6 real replies rated blind by an audio-only SLP-style listener, tiredness went from 4.2 to 5.2 out of 7 and naturalness from 6.3 to 5.9 (`scripts/voice-bench/`).

The student's raw words are not sent to Vidu as motion prompts by default, and Vidu's own action library is off: both made it invent actions (a pen in her hand turned into a cup).

**Long hisses.** Gemini sometimes turns the start of a word into seconds of hiss ("th... three": 4.7 s and 5.3 s of hiss around the word). `HissTrimmer` (`audio-io.js`, used by both bridges and the page) shortens each hiss run to 1.2 s and keeps the rest, so the word after it plays ("th... three" 13.2 s → 5.4 s, still transcribed as "three... three"); only Gemini's broken hum is still cut.

The server also writes everything it logs to `.cache/server.log`, and saves each reply the bridge cuts (whole audio and transcript) in `.cache/cut-replies/` (both local and gitignored).

Not yet verified with a real session: how long Vidu takes from the first audio to the character speaking (set the delay from the `[vidu] reply timing` log), whether its voice arrives on the video element or separately, and how well the codes and the student's words turn into actions.

### When the voice does not match the transcript

The main cause was the temperature. Below 1.0, Gemini's native-audio voice breaks while its transcript reads fine: a steady "aaah" (a pure tone, ~245 Hz rising to ~330 Hz, for up to 30 s) or the first words and then 20 s of silence. Measured with Ben, 15 replies per setting: 0.15 broke 15 (7 of 8 with spoken questions), 0.3 broke 12, 0.5 broke 13, 0.7 broke 1, and 1.0, 1.5 and the model default broke none. At 2.0 the words garble ("two, free, fou, fife"). A browser that had saved **Session → Override temperature** at 0.15 failed every spoken session while other browsers worked. The override is now limited to 1.0–1.5: a saved value outside that range is switched off on load (with a notice), and the relay corrects any setup that still sends one.

Gemini 3.8 Live occasionally sends audio that is not its own transcript: a steady "aaah", the first word and then seconds of near-silence, or a transcript with no audio at all (all three were recorded at the relay; they come from the model, not from the app). The app watches every reply (`DroneDetector`, `SilenceDetector` and an audio-length check, in `audio-io.js`). The drone check tells Gemini's broken hum (245–330 Hz, about 500–660 zero crossings a second) from a hiss (a struggle "sss" or a breath, 3,000+): a hum is cut after 2.5 s, a hiss only after 6 s, because a short hiss before a word is realistic for the patient (on 13 Nov three Vidu replies were cut 2.3 s into one, so their words never played; no speech in 300 GRID clips or the recorded Gemini replies is cut). It stops a broken reply, labels it in the transcript, and asks the patient once to say it again (a stage direction). In HeyGen mode the relay also stops a drone before more of it reaches the avatar, and the app transcribes what the avatar actually said and shows the match under each reply.

The microphone is also closed for the whole reply, from Gemini's first sign of answering until the voice has finished (plus 0.7 s for HeyGen's playback tail), when **Session → Close the mic while the patient talks** is on (the default). Otherwise a cough or a "take your time" in the 1–1.5 s before HeyGen's voice starts made Gemini think it was interrupted, and it cut its reply.

### Gemini's medical disclaimer

When a conversation touches health, Gemini sometimes ends a patient reply with its own safety line in the patient's voice ("This information is not medical advice or diagnosis. Please see a healthcare professional."), sometimes even in the patient's broken style ("n-not... m-medical... a-advice..."). There is no API setting for it: safety settings only control blocking. Two layers handle it:
- **The prompt** (`profiles.js`, conversation rules) tells the patient never to step out of the role: no disclaimers, no medical advice, health questions answered only as the patient would ("Doctor... knows."). Measured 13 Nov with Maria, each question in a fresh session: 2 of 21 health questions out of role before, 0 of 21 after; on 24 questions picked to provoke it, 0 of 24.
- **The relay** (`disclaimer-guard.js`) is the backstop: once a reply's transcript shows the disclaimer starting (matched with stutters, pauses and fillers taken out), the rest of that reply's audio and transcript goes neither to the page nor to the avatar, and the transcript bubble says it was cut. Gemini's transcript usually arrives with or before its audio, so the cut lands before the disclaimer is heard: with the old prompt and provoking questions (13 disclaimers in 24 replies) it cut 10, and none of the cut ones was audible in a transcription of what got through; the other 3 used phrasings it now also catches. It flags none of 335 in-character replies on record. When the transcript lags the audio, the first word or two can still get through.

## The patients

- **Ben** (67): moderate Broca's (non-fluent) aphasia, telegraphic, responds to first-sound cues.
- **Maria** (68): severe non-fluent (Broca's) aphasia with apraxia of speech and post-stroke "brain fog". She answers in one to four words, gropes for the start of words, needs questions repeated and slowed, follows only the first step of an instruction, tires as the session goes on, perseverates, and answers yes/no more reliably by nodding. She **cannot count from 1 to 10 on her own**; if the clinician starts the count or counts along, she gets to about five or six and still needs help to finish. She stays in character even when asked to "speak normally".
- Each profile's **Specific behaviours** (Patient tab, one per line) go into the prompt as rules for every turn. Built-in profiles carry a version: when one is rewritten, browsers that saved the old copy get the new one.
- Research basis for Maria: non-fluent aphasia features from the [ASHA Practice Portal](https://www.asha.org/practice-portal/clinical-topics/aphasia/); counting and other automatic speech is often relatively spared in aphasia ([Van Lancker Sidtis et al. 2003](https://labs.psych.ucsb.edu/grafton/scott/Papers/Vanlancker-Sidtis2003Brain%20and%20Language.pdf)), so Maria's counting difficulty describes a more severe presentation, as requested; fatigue and slowed processing after stroke ([effect of fatigue on word production in aphasia](https://www.research.ed.ac.uk/en/publications/effect-of-fatigue-on-word-production-in-aphasia/)).

## Voice

- Each profile has a Gemini voice, listed as female-sounding or male-sounding. Maria uses **Sulafat** (warm, female; Gacrux measured 128 Hz, in the male range) and Ben uses **Algenib** (gravelly; chosen on 9 Nov for sad, struggling Ben).
- Each profile also has a **"How the patient sounds"** description (pace, accent, pauses, laughter), which is added to the prompt.
- **Paste a VOICE PatientProfile prompt** into the Patient tab to use it as-is. With *Adapt a VOICE text-pipeline prompt* on, the app wraps it for live voice: JSON fields (`responseText`, `emotionCode`, `motionCode`) become spoken words plus `set_patient_state` codes with the same 0–9 meanings. The VOICE text stays verbatim between markers.

## Session recording

Each session is recorded automatically, as VOICE asks: the student's camera (face and upper body) and **both voices**. It is on by default; Session tab → *Session recording* turns it off.

- **Start.** When the session starts, the page asks for the camera along with the microphone. Recording begins as soon as the session connects. A red **REC mm:ss** badge stays on the stage while it runs, and the student sees a small preview of what the camera records.
- **Both voices, even with headphones.** The recording is mixed inside the page: the student's microphone plus the patient's voice exactly as it plays, whether it comes from the page's own player (3D, 2D), HeyGen's audio, Vidu's RTC stream, or the Live Avatar video. Nothing depends on the speakers being picked up by the microphone.
- **Stop and save.** *End session* (or closing the session any other way) stops the recording and saves it. The video goes to the server every 2 seconds while the session runs, so a crash or a closed tab still leaves everything up to that moment. If the server misses a piece, the page offers the rest of the video (from that piece on) as a download. Pieces the server has confirmed are not kept in the page, so a long session does not fill the tab's memory.
- **Where it is.** **Evidence → Recordings** lists the saved sessions; each can be played in the page or downloaded. The files are in `recordings/` (MP4 where the browser can record it, as in Chrome and Safari; otherwise WebM), each with a small JSON record (start, length, size, patient, avatar mode). Each recording's link carries its own random token (`/recordings/<id>.mp4?t=…`): only someone given that link can play it. On a hosted copy (with `ACCESS_KEY`) a page lists only the recordings it made itself, so one student cannot see another's; `ADMIN_KEY` (`?admin=`) lists them all, for staff. `recordings/` is gitignored: it is student video. VOICE will replace this local store with its own upload endpoint (`POST /api/recordings/start`, `/<id>/chunk?seq=n`, `/<id>/finish` is the shape to map).
- If the camera is refused or missing, the session is still recorded with both voices and the page says so.
- **Format.** MP4 with H.264 (`avc1`) and AAC, which Chrome, Safari and QuickTime all play. That format cannot change picture size inside one file, so the Gemini camera option shares the recording's camera instead of opening the webcam again, and if the webcam still changes resolution mid-session, the recording continues in a **part 2** that starts the moment the change is seen (Evidence shows "part 2"). Only the last fraction of a second of part 1 is lost to that; part 2 starts with it. (`avc3` would allow size changes in one file, but Safari and QuickTime cannot open it.)

## Real-time feedback for the student

Two prompts on the stage while the student speaks, as VOICE asked; both run in the browser (nothing is sent anywhere) and are on by default (Session tab → *Real-time feedback for the student*). Every prompt is logged in the evidence (`coach_prompt`), and the Evidence tab shows the student's median pace and how many prompts appeared.

- **Speaking pace → "Try speaking a little more slowly."** The mic audio is measured as it arrives (`public/js/speech-rate.js`): syllables are counted as loudness peaks of the voice band (300–2500 Hz), the method of de Jong & Wempe (2009), and divided by the time spent speaking, pauses left out. The patient's voice is not counted. The prompt appears when the pace over the last 5 s of speech stays at or above the threshold for half a second (then not again for 20 s), usually 3–4 s into fast speech. Each learner turn also keeps its pace (`turn.pace`).
  - Measured (`node scripts/speech-rate-bench.mjs`): 7 macOS voices time-stretched to exact speeds (macOS voices will not speak slower than ~160 words/min): 13% error, r = 0.88. Real speakers (GRID corpus, 312 sentences): 14% syllable-count error, no bias.
  - Threshold (Session tab): **4.6 syllables/s** (default) prompts none of the voices at 100, 130 or 160 words/min, 2 of 7 at 190, 5 of 7 at 220, all at 260. 4.2 prompts all from 190 up (1 of 7 slower ones too); 5.0 only very fast speech.
- **Facial movement → a sample prompt.** MediaPipe Face Landmarker blendshapes on the student's camera, about 10 times a second (`public/js/face-coach.js`), compared with the student's own neutral face from the first 3 s. Default movement: **smile** → "Nice warm smile: it helps Maria feel at ease." (held 0.5 s, at most every 30 s). Alternative: **brows drawn down** → "Try relaxing your face…".
  - Measured (`node scripts/face-coach-bench.mjs video.mp4 …`): on Maria's face in the demo video, smile fired exactly at her visible smiles; on ~5 minutes of a real student talking to Maria (webcam), the face was found in 100% of frames and neither movement fired falsely. Smile is the more reliable signal; the brow score stayed small (max 0.32).
- Tests: `tests/unit/coach.test.mjs`; in the app, offline (mock Gemini, slow and fast speech, a smiling face as the camera): `node tests/e2e/coach-e2e.mjs --face=<video> --from=<s> --crop=x,y,w,h`.

## The student's facial expression (emotion estimate)

An estimate of which of seven expressions the student's face shows (neutral, happy, sad, angry, afraid, surprised, disgusted), from the camera, in the browser (nothing is sent anywhere). On by default (Session tab → *Student's facial expression*).

- **How.** The same MediaPipe Face Landmarker that drives the face prompt, about 10 frames a second (`public/js/face-emotion.js`). Each frame gives 21 facial movements (blendshapes: brows, lids, lips, jaw) and 10 distances between face landmarks (brow height above the eyes, eye opening, mouth corners, upper lip, jaw), aligned with the eyes and scaled by their distance, so head tilt and distance to the camera do not change them. Each is measured from the student's own **resting face**: the 30th percentile of the last 90 s, learned in the first 3 s and followed after that, so a student who smiles at the start or whose mouth turns up at rest still has a neutral resting face. A linear model scores the seven expressions; the scores are smoothed over 0.5 s and the shown expression changes only when a new one holds for 0.8 s.
- **Where it shows.** A label on the stage ("Expression: happy"; *Show it live on the stage*). The Evidence tab: share of the tracked time per expression (bar and table), a timeline of the session, and a tile with the main expression. Under a saved recording: a strip of the expressions along the video that follows playback; a click jumps there. The evidence export has the timeline (`expressions`), the event log an `expression` event at each change, and VOICE gets `expression` and `expression_summary` messages (see Embedding).
- **Model.** Expressions follow the Facial Action Coding System's action units (brow raise and lowering, lid widening and tightening, upper-lip raise, lip-corner pull and depression, lip stretch and press, jaw drop). MediaPipe's blendshape model reports cheek raise and nose wrinkle as 0 on every frame and brow raise and eye widening only rarely (4,143 frames of actors' faces), so hand-set FACS weights got only 29% of clips right; the shipped weights are fitted (multinomial logistic regression, L2 0.1) on video of actors speaking with each emotion: **RAVDESS** actors 1–4, 240 clips (Livingstone & Russo 2018, *PLoS ONE* 13(5): e0196391, [CC BY-NC-SA 4.0](https://zenodo.org/records/1188976)). The weights therefore carry that licence: non-commercial research use, with attribution, shared alike. A preference for neutral (`neutralBias` 0.5) shows an expression only when it is clearer.
- **Measured** (`node scripts/emotion-bench.mjs eval --fit`: fitted on three actors, tested on the fourth, each in turn, running as in the app: resting face learned during a session of that actor's clips in random order). Of 240 clips, **49%** get the right expression (balanced 47%; chance 14%):

  | Expression | Right | Mostly confused with |
  | :--- | ---: | :--- |
  | Happy | 91% | — |
  | Disgusted | 84% | — |
  | Neutral | 67% | surprised |
  | Angry | 34% | neutral, surprised |
  | Surprised | 31% | neutral, afraid |
  | Sad | 13% | neutral |
  | Afraid | 13% | surprised, neutral |

  Without the preference for neutral, 52% of clips are right, but only 33% of neutral faces stay neutral. The face was found in 100% of the 8,942 frames.
- **Limits.** These are actors posing emotions while saying a sentence, 4 faces (2 women, 2 men), front-on and evenly lit; a student's spontaneous expressions are subtler, and webcams, glasses and lighting vary, so expect lower accuracy. It reads **what the face shows, not what the student feels** (a nervous student may smile; talking moves the mouth). Use it next to the recording, as a pointer to moments worth watching, not as a score. Happy and disgusted are reliable; sad, afraid and surprised are not yet. More actors would help: RAVDESS has 24.
- Tests: `tests/unit/face-emotion.test.mjs` (geometry unaffected by tilt and distance, each expression's typical movement read correctly, resting face, hold time, face lost, totals). In the app, offline: `node tests/e2e/expression-e2e.mjs` (mock Gemini; RAVDESS clips as the camera: neutral → happy → neutral → surprised; checks the live label, the evidence, the recording's timeline, the Evidence tab and the strip under the video). The RAVDESS videos stay in `.cache/` (gitignored): download `Video_Speech_Actor_01.zip`…`04.zip` from the link above, unzip into `.cache/ravdess.nosync/`, then `node scripts/emotion-bench.mjs extract .cache/ravdess.nosync/Actor_0*`.

## The student's movements

- **What it measures.** From the student's camera, in the page (nothing is sent anywhere), using MediaPipe's face and hand landmarks:
  - **where they look:** facing the patient on the screen, looking away to a side, looking down (at notes), or not in view;
  - **nods and head shakes:** quick back-and-forth head movements standing on their own (talking bobs the head too, and a slow look down at notes and back is not a nod);
  - **leaning in or sitting back:** the face's distance from the camera;
  - **hands:** a gesture (a second or more of hand movement), pointing (the index finger out) and touching the face.

  Everything is measured against the student's own usual position (the median of the last minute), so the camera can sit above, below or beside the screen.
- **Where it shows.**
  - A label on the stage ("Facing the patient", "Nod", "Looking away"; *Show it live on the stage*).
  - The Evidence tab: the share of time per state, counts of each movement, a timeline, and a *Facing the patient* tile.
  - Under a saved recording: the same timeline along the video; a click jumps there.
  - During a naming item, a gesture or pointing highlights the **Gestural** cue for the student to log (they decide).
  - The evidence export has `movements` (timeline and counts); the event log has `movement` and `posture` events. VOICE gets `movement`, `posture` and `movement_summary` messages.
- **How it was tested.** `node scripts/movement-bench.mjs synthetic`: a 3D person (Maria or Ben) performs a scripted 80-second scenario (two kinds of nods, talking, looking down and aside, a glance, a head shake, leaning in and back, a gesture, pointing, a hand on the chin) in front of a webcam-like camera, in eight conditions (both characters, 640×480 and 1280×720, 10 or 15 frames a second, sensor noise, the camera above eye level, faster and smaller movements). Every frame is rendered and read by the app's own code, and each step is checked. `record` and `takes` do the same with real webcam takes of a person following on-screen instructions (`scripts/movement-bench/protocol.js`; the takes stay in `.cache/movement-takes.nosync`). `replay` re-scores saved runs in a second when tuning. Unit tests: `tests/unit/movement.test.mjs`.

## Students and instructors: practice, AI analysis, grading

Two views of the same app. The **instructor** uses the full lab and a class page, **Class & grading** (`/instructor.html`, linked at the top of the lab). A **student** opens a personal link (`/?s=…`) and sees only what practice needs. A student never sees results straight away: the AI analyses each session for the instructor, who writes the final feedback and score and releases them. Only then does the student see the score and feedback, under **My grades**.

- **Students tab.** Add each student by name (email optional) to make their personal sign-in link; **Copy link** and send it to that student only. **New link** ends the old one; **Remove** ends it too and keeps the student's sessions.
- **Assignments tab.** Each assignment sets the patient (as edited in the lab in that browser), the avatar (3D and 2D are free; Vidu and HeyGen are paid), the task, the two live tips (speaking pace, smile) and instructions for the student. Students see every assignment that is not archived. On a hosted copy, students cannot use the paid avatars unless an assignment chooses one.
- **The student's view.** The student sees a bar with their name, **Practice** and **My grades**. Before a session, a briefing: the assignment, the patient (age, stroke, aphasia, background), and what is recorded and who sees it. During a session: the patient, Start/End/Mute, the task card with cues and outcomes, the transcript, and the tips the assignment turned on. There are no setup tabs, typing, emotion codes, live expression or movement labels, or Evidence tab; all of that is still measured, for the instructor and the AI. **End session** submits the session: its record (transcript, task items, cues and outcomes, pace, movements, expression timeline) and its recording, which stays on the server for the instructor. The student then sees "Session submitted".
- **The AI's analysis** (`analyzeSession` in `server.js`, Gemini 3.8 Flash). Gemini reads the session as one detailed written record (`analysis.js`).
  - **Totals:** turns, the student's average speaking pace and the fast turns, how long the student usually waited after the patient finished, interruptions, cues, tips, the camera's shares and counts, and the expression shares.
  - **Task items:** each item, its cues and the patient's answer.
  - **A timeline in session time:**
    - every line said, by the student or the patient;
    - for each student line: how long after the patient finished it came (or that it came while the patient was still talking, or a second question before any answer), and its pace;
    - for each patient line: how the patient looked (sad, frustrated with speech…), and whether the student cut them off;
    - every nod, head shake, hand gesture, point and touch of the face;
    - each look away or down, or out of view;
    - leaning in and sitting back;
    - each non-neutral facial expression (an estimate);
    - picture cards, hints, cues, outcomes, and the tips shown.

  It scores the student clinician 0–10 on six skills from Supported Conversation for Adults with Aphasia and the task (`public/js/rubric.js`). Each skill gets a rationale and timestamped moments. The answer also has strengths, things to work on, a draft note to the student and the limits of the analysis. The suggested grade is the weighted mean of the skills it could observe, out of 10, in half points. The instructions tell the model how far to trust the camera notes: gaze, leaning, nods and hands are fairly reliable; the expression is right about 60% of the time, so it should not rest a judgment on a single expression note. The record is kept with the analysis: **What the AI read** on the review page. A 10-minute session costs about 1.5 cents (about 3 from 2027). The analysis starts as soon as the session is submitted. A failed analysis can be run again.
  - **Video (off).** With `ANALYSIS_VIDEO=1`, the student's page also records a small copy of the session: the camera at about 320×240, a few frames a second, both voices, about 0.7 MB a minute (`aiCopy` in `session-recorder.js`). Gemini then watches it as well, at low media resolution. That costs about 4 times as much, about 6 cents for 10 minutes, and sends the student's video to Google. A copy over 14 MB (about 20 minutes), or one the model refuses, is left out and the page says so.
- **Submissions tab.** Every session, newest first, shows its AI status (waiting for the video, analysing, suggested score, failed) and its grade (not graded, draft, released). **Review** shows:
  - the recording, the measurements, the task items and the transcript (click a time to play from there);
  - the AI's analysis (expand a skill for its reasons and moments);
  - the feedback form, pre-filled from the AI's draft and suggested score.

  **Save draft** keeps the grade to yourself. **Release to student** shows the student the score and your feedback, and nothing else (never the AI's analysis). **Withdraw** takes it back.
- **Privacy.** The class lives in `classroom/` (`CLASSROOM_DIR`; gitignored: student records and grades), with video copies next to the submissions. The student's own link is the student's credential, and the server checks it on every request. A student only ever reads their own released grades; the class pages need the instructor. On a hosted copy that means the staff key: `/instructor.html?key=…&admin=…`. On this computer without keys, whoever uses it is the instructor. Students' links do not need the shared access key. Only the written record goes to Google's Gemini (the video too only with `ANALYSIS_VIDEO=1`); the student's briefing says what is recorded and what the AI reads. Get the students' consent before using it in a course.
- **Hosted (Cloud Run).** `deploy/cloud-run.sh` keeps the class in the recordings bucket (`CLASSROOM_DIR=/recordings/classroom`) and prints the staff link to the class page.
- **Tests.** `tests/unit/analysis.test.mjs` covers the record the AI reads: every kind of detail, in time order, with short moments left out. `tests/unit/classroom.test.mjs` covers:
  - the roster and its links;
  - assignments;
  - submissions and the video copy;
  - the analysis queue, including waiting, failing and running again;
  - that grades stay hidden until release;
  - ids that never reach the file system;
  - the rubric's arithmetic.

  `node tests/e2e/classroom-e2e.mjs` runs the whole loop offline in headless Chrome. It uses the mock Live server, a mocked analysis and Chrome's fake camera, and covers the student's view, a session with a cue and an outcome, submission (no video to the AI), the analysis of the record, the review page with what the AI read, release, the student's grade and a bad link. It also covers a hosted copy's keys: the staff key for the class, a student's link for the lab and the live relay. Screenshots go to `test-output/classroom-e2e/`.

## Embedding in VOICE

`/?embed=1` is the student's view: the patient, the session controls, the transcript and the Task tab (picture card, Hint, outcomes); no setup tabs. The link sets it up:

```
https://<host>/?embed=1&patient=maria&avatar=vidu&task=naming&key=<ACCESS_KEY>
   avatar: vidu | 3d | 2d | heygen | live      task: naming | completion | …      record=0 · feedback=0 to turn those off
   emotion: 0 (off) | 1 (tracked and sent to VOICE, not shown to the student; the default) | live (also shown on the stage)
   movement: 0 | 1 | live (the student's movements, the same way)
```

VOICE embeds it with the camera, microphone and autoplay allowed:

```html
<iframe src="https://<host>/?embed=1&patient=maria&avatar=vidu&task=naming&key=…" allow="camera; microphone; autoplay" style="width:100%;height:800px;border:0"></iframe>
```

Messages (`window.postMessage`), only with the embedding page and only if its origin is one of `EMBED_ORIGINS`:

| From the lab `{ source: 'Clearcue', type, … }` | |
| :--- | :--- |
| `ready` | patient, task, avatarMode, recording |
| `session_started` | sessionId, patient, avatarMode, task, recording |
| `feedback_prompt` | kind (`pace` / `face`), text, rate or movement |
| `expression` | the student's facial expression changed: expression (`neutral`, `happy`, `sad`, `angry`, `fearful`, `surprised`, `disgusted`, or null when the face left the camera), confidence |
| `expression_summary` | at the end: main expression, tracked seconds, seconds per expression (the timeline is in `session_ended` → `evidence.expressions`) |
| `movement` | the student made a movement: movement (`nod`, `shake`, `gesture`, `point`, `touch`), amplitude (degrees, for nods and shakes) |
| `posture` | where the student looks or how they sit changed: posture (`facing`, `away`, `down`, `unseen`), lean (`usual`, `in`, `back`) |
| `movement_summary` | at the end: counts per movement, seconds per state, share of time facing (the timeline is in `session_ended` → `evidence.movements`) |
| `hint`, `item_outcome` | the task events |
| `recording_saved` | id, seconds, complete, `urls` (the saved videos, with the key) |
| `session_ended` | summary (duration, turns, latency, cues…) and the full `evidence` (turns, events, task outcomes) |

To the lab: `{ target: 'Clearcue', type: 'start' }`, `{ type: 'end' }`, `{ type: 'task', task: 'completion' }`. `public/embed-test.html` is a test host page that does all of this (open `/embed-test.html?avatar=vidu`).

**Hosting.** voice-sim.org is served over HTTPS, so the lab must be too, on a public host. `Dockerfile` builds it for any container host with HTTPS and WebSockets (Google Cloud Run, AWS App Runner, Fly.io). Settings are environment variables, the same names as `.env`, plus:

| Variable | |
| :--- | :--- |
| `ACCESS_KEY` | required in every link (`key=`); without it the API, the live relay and the recordings answer 401. Set it on any public copy: the lab spends Gemini and Vidu credit. |
| `EMBED_ORIGINS` | pages that may embed it (default `https://www.voice-sim.org https://voice-sim.org`); others are refused by the browser (`frame-ancestors`). |
| `RECORDINGS_DIR` | where recordings go; a container's own disk is wiped on restart, so point it at a mounted bucket until VOICE's upload endpoint takes over. |
| `RECORDINGS_CHUNKED` | `1` with a mounted bucket: each 2-second piece is stored as its own file and the video is served by reading them in order. Nothing grows in the container's `/tmp` (memory on Cloud Run), and a restarted server carries on with the next piece. |
| `ADMIN_KEY` | staff only: `/api/recordings?key=…&admin=…` lists every student's recordings. `deploy/cloud-run.sh` makes one and prints the link. |
| `HOST` | `0.0.0.0` in the container (set in the Dockerfile). |

The 3D patients need `npm run fetch-models` before building the image; Vidu Maria and the 2D avatar do not. Tested offline: `node tests/e2e/embed-e2e.mjs` (another origin embeds the lab, starts and ends a session by message, gets the recording link; an unlisted origin is refused; a missing key gets 401).

## How it maps to VOICE

| VOICE | Here |
| :--- | :--- |
| `PatientProfile.dialogueConfig.systemPrompt` | **Patient** tab: tunable aphasia profile → generated `systemInstruction`, or a pasted VOICE prompt with the live-voice adapter |
| `PatientProfile.ttsConfig` (ElevenLabs) | Gemini prebuilt voice + "How the patient sounds" |
| Unity patient (Ben, Maria) | Rocketbox 3D patient with the same 0–9 emotion and motion contract |
| Browser speech recognition, hold **R** | Gemini native audio input; **Session** tab: automatic VAD, or push-to-talk (hold R) |
| `emotionCode` / `motionCode` from the dialogue backend | `set_patient_state` function call (declared `BLOCKING`) |
| `EmotionController` → facial bridge | **Avatar → Emotion → face mapping (3D)** editor |
| `TTSManager.UpdateMotion` on audio start | **Body motion → Motion trigger: when audio playback starts** |
| uLipSync | Visemes from the audio, aligned to the output transcription |
| `BeginProcessingPresentation` | Processing look while waiting |
| Phase 1 sections A–D | **Task** tab: Object naming (picture cards sent to the model as images), Word fluency, Sentence completion, Responsive speech |
| `SessionTurn` / `SessionEvidence` / cue events / `SessionTaskProgress` | **Evidence** tab: kept separately, exported as JSON |
| Phase feedback | **Generate feedback** (`gemini-3.8-flash`, structured JSON, 1–4 / N/A) |

## Tests

```bash
npm test             # unit tests: prompts and VOICE adapter, morph naming, presets vs the real rig, photo-mesh geometry, MP4 parsing,
                     # text → phonemes, and lip sync on two recorded Gemini replies (closures, timing, jitter, no transcript)
npm run test:visual  # renders every expression, viseme and motion, photo → 3D, lip sync in the app, and a full session against a mock Live API
npm run test:e2e     # every feature against the real services (Gemini Live + HeyGen sandbox) with a simulated microphone → test-output/e2e/report.md
```

`test:e2e` (`tests/e2e/features.mjs`) drives the real app in headless Chrome. The microphone is simulated: spoken questions (macOS voices) are played through the app's own capture path, and an echo option feeds the avatar's voice back into it, like laptop speakers with no echo cancellation. Every reply is checked word by word: on-screen transcript vs Gemini's audio (tapped from the page and transcribed with `/api/transcribe`), and in HeyGen mode vs what the avatar actually said. It covers 3D, 2D, Gemini Live Avatar and HeyGen modes, typed, spoken and push-to-talk input, barge-in, the laptop-speaker mic gate, mute, the naming task with cues and outcomes, evidence export, generated feedback, credential checks and error messages, profiles and prompts, scenes and framing, the HeyGen avatar picker, and recovery from broken Gemini audio. `--heygen-real` adds one session with a real (paid) HeyGen avatar.

Lip-sync benchmark (macOS; uses the system voices, which report when each word starts):

```bash
npm run lipsync:corpus     # 240 clips with word timings → .cache/lipsync-corpus.nosync (also enables the corpus unit test)
npm run lipsync:benchmark  # word-start error and m/b/p closures, as shown on screen while streaming
npm run lipsync:calibrate  # retrains public/js/lipsync-model.js from the corpus
```

`test:visual` drives headless Chrome over the DevTools protocol (`scripts/visual-test.mjs`) and writes one contact sheet per plan to `test-output/visual/`, so a change to a preset can be checked at a glance. Plans live in `tests/visual/*.json`, and the mock Live server is `tests/mock-live-server.mjs`. The 3D test bench is `/avatar-test.html?character=maria&framing=closeup`.

## Files

```
server.js                    static files + vendor libraries, /api/config, /api/check-key, /api/feedback, /live relay
classroom.js                 the class: roster and sign-in links, assignments, submissions, the AI analysis queue, grades
analysis.js                  what the AI reads: the session as one detailed timeline, its instructions and answer format
public/js/rubric.js          the grading rubric (six skills, weights, the suggested grade out of 10)
public/instructor.html       Class & grading: submissions with the AI's analysis and the grade form, students, assignments
public/js/instructor.js      its page logic
public/js/app.js             UI, session lifecycle, turn and evidence wiring, avatar panels
public/js/avatar3d.js        3D patient: Rocketbox/GLB loading, materials, seated pose, FACS/ARKit expressions, visemes, motion, tears
public/js/clinic.js          the clinic room: chair, table, assessment materials, wall visual aids
public/js/hair.js            Maria's procedural grey bob, fitted to her head mesh
liveavatar.js                HeyGen LiveAvatar (LITE): sessions, avatars, photo avatars, Gemini audio → avatar bridge
disclaimer-guard.js          cuts Gemini's own medical disclaimer from patient replies at the relay
vidu.js                      Vidu S2-Avatar (Component Edition): sessions, control websocket, Gemini audio, transcripts and codes → character,
                             per-object hand movements (objectMotion)
public/js/hand-tremor.js     the hand tremor drawn over the Vidu video (MediaPipe hand landmarker + WebGL)
public/js/table-card.js      the naming task's picture drawn onto the card on her table in the Vidu video
public/js/voice-fx.js        the tired voice (slower, lower, softer, less crisp) applied before Vidu
speech-pacing.js             lengthens the patient's word-finding pauses before the avatar speaks them
scripts/vidu-bench/          recorded Vidu experiments: run.mjs (scripted sessions), analyze.py, tremor.py, judge.mjs, compare_clip.py, viewer.mjs
scripts/voice-bench/         record.mjs (real patient replies through the relay) and evaluate.mjs (measured + blind listener ratings)
public/characters/maria/     Maria's textures (face from the reference photo, outfit, grey hair), from scripts/maria/build.sh
assets/maria-reference/      the reference photos Maria is styled after
public/js/face-transfer.js   photo → 3D face (MediaPipe landmarks, UV render pass, detail transfer, skin and hair matching)
public/js/characters.js      built-in and custom characters (photo / GLB), stored per browser
public/js/store.js           IndexedDB helper
public/js/lipsync.js         lip-sync timeline: audio analysis, transcript forced alignment, viseme sampling
public/js/g2p-en.js          English text → phonemes (lexicon + letter-to-sound rules)
public/js/lipsync-model.js   trained phoneme models for the aligner (generated by tests/lipsync/calibrate.mjs)
backups/2026-10-19-learned-lipsync/  the learned mouth motion (mouth-motion.js, mouth-model.js, mouth-retarget.js) and the app as of 19 Oct
public/js/avatar.js          2D SVG avatar
public/js/live-session.js    BidiGenerateContent client (setup, resumption on GoAway, tool responses)
public/js/audio-io.js        16 kHz mic capture (AudioWorklet), 24 kHz playback (feeds the lip-sync timeline, can hold for the transcript)
public/js/video-player.js    Live Avatar fMP4 → Media Source Extensions
public/js/profiles.js        sample patients, voices, prompt builder, VOICE prompt adapter, set_patient_state tool
public/js/tasks.js           task sections, cues, outcomes, picture cards; the shared VOICE scripts (shirt, umbrella)
                             and the Hint order (meaning → first sound → model)
public/js/evidence.js        evidence recorder
public/js/session-recorder.js  session recording: camera + both voices mixed in the page, sent to the server in 2 s pieces
recordings.js                saves the session recordings (recordings/, gitignored), lists them, plays them back with ranges
public/js/speech-rate.js     speaking-pace meter (syllables per second of speech) and the pace prompt rule
public/js/face-coach.js      facial-movement prompt (MediaPipe blendshapes against the student's neutral face)
public/js/face-emotion.js    the student's facial expression estimate (FACS expressions from the same blendshapes)
public/js/access.js          a hosted copy's access key on every request
public/embed-test.html       a test host page: embeds the lab, sends start/end, logs its messages
Dockerfile                   the lab as a container for HTTPS hosting
scripts/speech-rate-bench.mjs, scripts/face-coach-bench.mjs   how well pace and face are measured
scripts/emotion-bench.mjs    how well the expression estimate matches labelled emotions (RAVDESS actors)
scripts/demo/                the automated demo recorder (record-demo.mjs)
scripts/fetch_rocketbox.py   download + convert Rocketbox avatars
scripts/maria/               rebuild Maria's textures from the reference photos (build.sh)
scripts/visual-test.mjs      headless Chrome screenshot harness; run-visual-tests.mjs runs the suite
scripts/tts-marks.swift      macOS speech with word timings; make-lipsync-corpus.sh builds the lip-sync corpus
tests/lipsync/               lip-sync benchmark, calibration, streaming helper; public/test-assets/lipsync/ holds two recorded Gemini replies;
                             grid.mjs, human-mouth.mjs, train-mouth.mjs, compare-avatar.mjs learn from and score against GRID videos
scripts/fetch_grid_subset.py GRID subset over HTTP range requests (remote_zip.py); grid_frames.py, face-measure.mjs measure the videos
scripts/avatar-*.mjs         headless 3D patient: measure it speaking (avatar-measure), calibrate its shapes (avatar-calibrate);
                             lipsync-sheet.mjs/.py draw speaker vs avatar side by side
```

In DevTools:
- `voiceLab.buildSetup()` shows the exact setup message.
- `voiceLab.evidence.toJSON()` shows the current record.
- `voiceLab.avatar3d.info()` shows the loaded rig.
- `voiceLab.rt.lipsync` is the lip-sync timeline (its `frames`, `words` and `phones`).

## What has and has not been verified

**Against `gemini-3.8-live` on Agent Platform (15–16 October 2026):**
- Live Avatar "Ben" plays as fragmented MP4 (`avc1.42c01f` + `mp4a.40.2`, 704×1280, voice muxed in), streams idle video between turns, and still sends output transcription.
- The expression function must be declared `BLOCKING`. Non-blocking plus a `SILENT` response made the model end its turn without speaking.
- Warm replies arrive in about 0.7–1.3 s after typed input; the first Live Avatar reply takes about 4 s.

**Locally (unit and visual tests):**
- All 10 emotions, 15 visemes and the motion clips on both characters.
- Photo → 3D in both directions (Ben's face on Maria's body and the reverse).
- A GLB upload with ARKit morphs.
- A full session with the 3D patient against the mock Live API (codes → face, audio → visemes, turn records).
- Mode switching between 3D, 2D and Live Avatar.
- Lip sync in the app on a recorded Gemini reply: every m/b/p closes the lips, and no sustained closures appear elsewhere.
- The student's facial expression estimate on 240 labelled RAVDESS clips (49% right, tested on actors left out of the fit; see above), and in the app with those clips as the camera (live label, evidence, recording strip). Not yet tested: real students' faces.
- Session recording in Chrome with synthetic inputs (a moving picture as the camera, one tone as the student, another as the patient): a 6 s MP4 (H.264 + AAC) saved through the server, plays back in Evidence → Recordings, and both tones are in its sound at the same level. A camera that drops from 640×360 to 480×270 mid-recording gives two parts; part 2 plays fully in Chrome and macOS AVFoundation, part 1 up to the change. Not yet tested: a real 5-minute session with the camera and headphones.

**Not yet verified:**
- The 3D patient in a real Gemini session with microphone input. Tests used typed input; headless Chrome cannot capture audio here.
- Photo → 3D with real photographs. Tests used rendered faces, to avoid using real people's photos.
- Rendering performance on lower-end laptops.
- Lip sync with Bluetooth headphones. Chrome may not report their latency; use **Audio output delay**.
