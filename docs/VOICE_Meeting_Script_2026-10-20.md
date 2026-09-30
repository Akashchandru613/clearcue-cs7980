# VOICE meeting, 20 Oct, 1 AM: script and cheat sheet

Deck: https://claude.ai/artifact/DZ1hcp5YH7WsvTQonnN5BB (16 slides; press N for speaker notes)

---

## 1. Before the meeting (15 minutes)

1. **Wired headphones in.** On laptop speakers the mic hears Ben and Gemini cuts him off after one word.
2. **Start the app yourself**, so it doesn't depend on the Claude app. In Terminal:

   ```bash
   cd ~/Documents/clearcue-cs7980/.claude/worktrees/new-session-514f8a/voice-gemini-live-lab
   npm start
   ```

   If it says the address is already in use, the server from my Claude session is still running. Stop it with:

   ```bash
   lsof -ti tcp:8787 | xargs kill
   ```

   Then run `npm start` again.
3. **Chrome → http://localhost:8787**, then press **Cmd + Shift + R**.
4. **Session tab:** Backend = Google Cloud Agent Platform, model = `gemini-3.8-live`, then **Check API key** (should be green).
5. **Avatar tab:** Avatar mode = 3D patient.
6. **Do one test turn with Ben.** If it sounds right, make a screen recording of a good turn (**Cmd + Shift + 5**). That's your backup if the live one breaks in the meeting.
7. Open the deck in another tab.

---

## 2. The talk, slide by slide (about 12 minutes)

**Slide 1 · Title**
"This week I explored whether Gemini 3.8 Live could be VOICE's patient: hearing the student and answering in one model. I built a small lab in the ClearCue repo, without touching the VOICE code, and measured it. I'll show what works, how it compares with what VOICE uses today, what VOICE could use now, and one problem I found today."

**Slide 2 · What I explored**
"Four pieces, each tested on its own. Gemini Live as the patient. Google's Live Avatar, a talking face rendered as video. Our own 3D patients in the browser. And lip sync that matches the words. 'Measured' means I have numbers; 'prototype' means it works but isn't fully tested."

**Slide 3 · How it's built**
"Same session loop as VOICE. VOICE today chains four services: browser speech recognition, OpenAI, ElevenLabs, then Unity. The lab uses one live connection to Gemini, through a small local server that keeps the key off the browser. VOICE's emotion and motion codes, 0 to 9, still come through, as a function call."

**Slide 4 · What I measured**
"From the moment the student stops talking to the patient's voice: about one and a half seconds. The codes arrive before the voice. One catch: the function has to be declared blocking, or the patient goes silent. The transcript is the unreliable part; it's sometimes late or missing."

**Slide 5 · Speed and cost** (see the cheat sheet in section 4)
"Gemini measured 1.5 to 1.6 seconds. VOICE hasn't been measured yet, so I won't claim a number, but it waits for each of four steps and for the whole ElevenLabs clip, so my estimate is 2.5 to 5 seconds. On cost they're the same: under a cent per reply, about a dollar ten per 30-minute session. In VOICE, 94% of the cost is ElevenLabs, and switching to their Flash model would halve it whatever we do with Gemini. Live Avatar costs about eight times as much."

**Slide 6 · Other differences**
"The big one is the first row: today the patient only reads a transcript; with Gemini it hears the student, including pauses and hesitation. That matters for a communication-skills simulator. What we'd give up: ElevenLabs' voice choice and its exact timing for lip sync. The engineering cost is hosting: Lambda can't hold a live connection, so we'd need a small server."

**Slide 7 · 3D patients**
"Ben and Maria run in the browser with real facial muscle shapes for each emotion code, and motions for each motion code. You can also make a face from a photo, or load any GLB, including VOICE's Unity patients exported to glTF."

**Slide 8 · Live demo** → go to section 3.

**Slides 9 to 11 · Lip sync**
"Part 1: the transcript tells us which sound, the audio tells us when, so the lips close on m, b and p. On new test speech, 98% of m/b/p words close the lips. Part 2: I learned the mouth movement from 280 real speaker videos, and scored the avatar against the person with the same face tracker. Every measure got closer, for example lip gap from 0.52 to 0.62. That learned version is saved; for today's live demo I'm running the earlier version, the one I'd tested in full sessions."

**Slide 12 · What VOICE can use now**
"This doesn't need Gemini at all. VOICE already gets exact character timing from ElevenLabs, and there's an empty lip-sync method in Unity that never uses it. We can fill it with the learned mouth model, and grade the result with the same video comparison."

**Slide 13 · What VOICE could adopt next**
"Longer term: keep Unity and the task flow, and replace the speech chain with one Gemini Live session. I don't recommend Live Avatar as the patient: no body, no scenes, and we can't direct its face."

**Slide 14 · Limits and next steps** → add the finding in section 5.

---

## 3. The live demo (about 5 minutes)

Safe order, most reliable first:

1. **Play the sample** (Avatar tab → Lip sync → Play sample: Maria). This runs from the local server, with no network, and always works. Point at the lips closing on "my", "Maria", "bit", "puzzle".
2. **Start a session with Ben** and ask one short question. Watch the face react to the code, and the codes in the corner.
3. **Evidence tab:** turns, response time, codes, and **Generate feedback**.

The deck's slide 8 and the run-sheet mention switching **Mouth movement** to visemes. Skip that step: that switch belonged to the learned version, which is now saved and not in the live app.

**If Ben's voice breaks** (he says "Yeah" and goes quiet, or a long "aaaah"):
- Don't debug it live. Say: *"This is the issue I found today. The transcript and the codes arrive correctly, but the audio Gemini sends sometimes breaks."* Point at the transcript bubble, which has the full sentence.
- If the app shows the message *"Gemini sent a steady 'aaah' sound…"*, that's the guard I added cutting a broken reply.
- Play your backup recording, or go back to the slides.

---

## 4. Cheat sheet: VOICE today vs Gemini 3.8 Live

| | VOICE today | Gemini 3.8 Live |
|---|---|---|
| Pipeline | Web Speech API → gpt-4o-mini on Lambda → ElevenLabs Multilingual v2 → Unity | One Gemini Live session via a small server |
| Learner stops → patient's voice | Not measured; estimated 2.5–5 s | **1.47–1.64 s** (1.97 s on the first turn), measured 19 Oct |
| Emotion/motion codes | In the reply JSON | Function call, 0.35 s before the voice |
| Cost per reply | 0.74¢ (94% ElevenLabs) | 0.77¢ |
| 30-minute session | ≈ $1.10 | ≈ $1.10 (Live Avatar ≈ $9) |
| Cheaper option | ElevenLabs Flash: about half the price, faster | n/a |
| What the patient gets | A transcript | The learner's voice |
| Turn-taking | Hold R | Automatic, with interruptions, or hold-to-talk |
| Voices | ElevenLabs library, custom/cloned; 29 languages | 21 prebuilt voices; 97+ languages (reported) |
| Context | 128k in / 16k out | 131k in / 65k out |
| Session length | No limit | 15 min audio, ~10 min per connection, both extendable |
| Lip-sync timing | Exact character timing per clip | Transcript only, sometimes late |
| Hosting | AWS Lambda | Needs a server holding a WebSocket |
| Data | Chrome speech service, OpenAI, ElevenLabs | Google; paid tier isn't used to improve Google's products |

Prices: Gemini audio $3 in / $12 out per 1M tokens; gpt-4o-mini $0.15 / $0.60 per 1M; ElevenLabs Multilingual v2 $0.08 per 1,000 characters (Flash $0.04).

---

## 5. The finding from today (say this honestly)

"Today I tested with a real microphone for the first time, and found a reliability problem. In my live browser sessions, more than half of Ben's replies came back broken: either one word and then near-silence, or a long steady 'aaah'. The transcript was always correct. I recorded the audio at our server, before it reaches the browser, so it isn't the lip sync or playback. It isn't my voice either: I replayed my recorded question six times and got six normal replies. In about 45 scripted test sessions through the same server, none broke. So the cause is somewhere in the live browser session or in this preview model, and I'm narrowing it down. For VOICE, it means Gemini Live needs a reliability test before we commit to it."

What I changed today because of it:
- **The mic closes while the patient talks** (on by default). This stops the cut-off on laptop speakers.
- **A guard drops a reply that turns into a steady tone.** It caught all four loud drones in the recordings. It doesn't catch the near-silent kind yet.
- **Lip sync in the live app is back to the 17 Oct version.** The learned version is saved in `voice-gemini-live-lab/backups/2026-10-19-learned-lipsync/`.

---

## 6. What I did this week

| When | What |
|---|---|
| 14 Oct | Built the VOICE Live Lab: Gemini Live relay, Ben and Maria profiles, VOICE codes 0–9 as a function call, 2D avatar, tasks, evidence log, feedback |
| 15–16 Oct | Google Cloud Agent Platform access with a service-account key; Live Avatar video working; report PDF and its script |
| 16 Oct | 3D patients (Rocketbox Ben and Maria), photo → 3D face, GLB upload, voice set-up; first transcript-aligned lip sync |
| 17–18 Oct | Lip sync learned from 280 real speaker videos (GRID corpus, MediaPipe); avatar scored against the people (lip gap 0.52 → 0.62) |
| 19 Oct | Measured voice-in speed and cost; compared with VOICE's stack; built the deck; found the audio reliability problem with a real mic; restored the 17 Oct lip sync for the demo |

---

## 7. Likely questions

**Is Gemini better than what VOICE has?** Faster by design and the same price, and the patient hears the student. But today's reliability problem has to be solved first, and we'd lose ElevenLabs' voices.

**What does it cost?** About a cent per reply, about a dollar ten per 30-minute session, the same as today. Live Avatar is about eight times more.

**What's VOICE's own latency?** Not measured yet. Timing one real VOICE turn is my first next step.

**Can VOICE use any of this now?** Yes. The lip-sync model works from ElevenLabs timing, which VOICE already receives. No Gemini needed.

**Why not Live Avatar?** No body, no scenes, we can't direct its expressions, and it costs about eight times as much.

**Is student audio safe?** It goes to Google. On the paid tier it isn't used to improve their products. Consent and IRB come first either way.

**Did you change the VOICE repo?** No. Everything is in ClearCue.

---

## 8. Next steps to propose

1. Time one real VOICE turn, so the comparison has two measured numbers.
2. Find the cause of the broken Gemini audio, or rule Gemini out for now.
3. Unity spike: drive Ben's and Maria's faces from ElevenLabs timing with the learned mouth model, then score it against video.
4. Try ElevenLabs Flash in VOICE: half the cost, lower latency.
5. Have an SLP review the patients' realism.
