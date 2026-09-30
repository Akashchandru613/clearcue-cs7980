# VOICE meeting, Fri 13 Nov: the HeyGen live patient, lip sync, and two papers. Script and cheat sheet

What to show:
- **The app:** VOICE Live Lab at http://localhost:8787.
- **The recording:** `docs/HeyGen_LiveAvatar_Test_Ben_2026-11-09.mp4`.
- **The screenshots:** `docs/Maya_Sad_in_VOICE_Live_Lab_2026-11-09.png` and `docs/Maya_Sad_No_Credits_Error_2026-11-09.png`.
- **The papers slide:** https://claude.ai/artifact/738zgv6jynBT5yNcjPuQM8 (share it first, or export it to PowerPoint).

---

## 1. Before the meeting (10 minutes)

1. **Start the app.** In Terminal:

   ```bash
   cd ~/Documents/clearcue-cs7980/.claude/worktrees/new-session-514f8a/voice-gemini-live-lab
   ```
   ```bash
   npm start
   ```

   Then open http://localhost:8787 in Chrome. If it says the address is already in use, the app is already running, so just open the page.
2. **Get a fresh Google token** if your last one is more than an hour old:

   ```bash
   gcloud auth application-default print-access-token
   ```

   Paste the result into `.env` as `GOOGLE_CLOUD_ACCESS_TOKEN=`. You don't need to restart the app.
3. **Open these, ready to share:** the recording, the two screenshots and the papers slide.
4. **On a video call,** share your screen with computer sound on, or nobody will hear the patient.
5. **Remember:** the HeyGen account has 0 credits. A paid avatar like Maya (Sad) will show the "no credits" error, and that's expected. Only the sandbox avatar works for free, for about 1 minute per session.

---

## 2. The talk (about 12 minutes)

**1 · Where things stand (30 seconds)**
"This is the VOICE Live Lab, my sandbox in the ClearCue repo. Gemini 3.8 Live plays the patient: it listens, decides what she says, and speaks with its own voice. The lab can show that patient in four ways:
- a 3D patient at a therapy table;
- a photoreal HeyGen avatar;
- a simple 2D face;
- Google's Gemini Live Avatar.

Today I'll cover three things: how the HeyGen version works, how lip sync works in each version, and what two new research papers mean for us."

**2 · How the pieces connect**
"The browser never holds a key. It talks to a small Node server on my machine, and the server talks to Google and to HeyGen. That's the same pattern VOICE uses.
- **Up:** the student's microphone, as 16 kHz audio, streams to Gemini.
- **Down:** Gemini sends three things back:
  - its reply as 24 kHz audio;
  - a transcript of that reply;
  - a function call, `set_patient_state`, with the same 0–9 emotion and motion codes VOICE already uses.
- **The patient:** her instructions come from a profile. Maria has severe non-fluent aphasia: one- to four-word answers, word searching, and she can't count to ten on her own."

**3 · How the HeyGen avatar works**
"HeyGen has a mode called **LITE**, where it only draws the face. Gemini is still the brain and the voice. HeyGen just turns Gemini's voice into a talking face.
1. **Start:** the server opens a HeyGen session and gets two things back: a video room for the browser, and a connection for sending audio.
2. **Relay:** while Gemini is speaking, my server copies its audio straight to HeyGen, in pieces of 0.4 seconds.
3. **Render:** HeyGen moves the face to match the audio and streams the video into the browser, with the voice inside the video.
4. **Interrupt:** if the student interrupts, the server tells HeyGen to stop at once."

**4 · Problems I found and fixed**
"Getting it smooth took some measuring.
- **Cut-off first syllables:** with no head start and smaller pieces, the avatar paused mid-word and clipped the first sound. I now hold 0.7 seconds before a reply starts, then send 0.4-second pieces.
- **Dropped connections:** HeyGen sometimes drops the audio connection in the middle of a reply, most often in long replies like counting. The avatar then froze while the transcript kept going. The server now reconnects in about 0.4 seconds and resends from just before where the avatar stopped, so the student sees one unbroken reply.
- **A broken Gemini voice:** below a temperature of 1.0, Gemini's voice sometimes turns into a steady 'aaah' or goes silent, while the transcript still looks fine. At 0.15 it broke 15 replies out of 15; at 1.0 and above, none did. I limited the setting to 1.0–1.5, and the app also detects a broken reply and asks the patient to say it again.
- **The mic hearing the patient:** on laptop speakers, a cough just before HeyGen's voice started made Gemini think it was interrupted. The mic now closes while the patient talks.
- **Checking what she really said:** the app transcribes the avatar's actual audio and shows it under each reply, so I can prove the face said the same words as the transcript."

**5 · Lip sync in the HeyGen version, and what a subscription would change**
"In the HeyGen version, **HeyGen's own model does the lip sync.** I send it audio, and it moves the mouth. Two things follow:
- **Timing:** the avatar starts speaking about 1 second after Gemini's first audio. That's my 0.7-second head start plus HeyGen's rendering.
- **No controls:** in LITE mode, HeyGen offers no lip-sync settings and no expression settings. The expression comes from the video the avatar was filmed from. That's why I chose Maya's **(Sad)** version for our patient.

Would paying help? Only partly.
- **Credits:** paying gets credits, at 1 credit per minute. The Essential plan is $99 for 1,100 credits, so about 18 hours of sessions. Right now the account has 0, which is why Maya (Sad) shows this error. [show the no-credits screenshot]
- **Custom avatars:** a custom avatar is a paid add-on, trained on about 2 minutes of video of a real person. It learns that person's expressions and mannerisms, so an actor could film a sad, slow, aphasic manner once.
- **What it still won't do:** even then, there's no live control. We can't say 'look confused now' with our 0–9 codes, and the avatar can't pick anything up. The codes are still logged, they just don't reach the face."

**6 · Demo: the sandbox recording** → section 3.

**7 · Lip sync in our own 3D patient, where we control everything**
"In the 3D version, my code moves the mouth, so I could measure it.
- **The method:** the audio is analysed in 10-millisecond steps before it plays. Gemini's transcript is turned into speech sounds and lined up with the audio, so we know *which* sound is playing, not just how loud it is. That's what makes the lips close for m, b and p but not for n, d and t.
- **Accuracy,** on 240 test clips with known word timings:
  - a word's mouth movement starts within 17 milliseconds of the real start (median);
  - the lips close on 98% of words starting with m, b or p;
  - they close by mistake on only 1% of other words.
- **Gemini's transcript isn't always on time.** Usually it arrives with the audio, but in some sessions it lagged by about 1.7 seconds. So the app waits up to 2 seconds for it, and falls back to audio-only lip sync if it never comes.
- **Learning from real people:** I also trained a version on real speakers' videos from the GRID corpus. It moves more like real people: the lip-gap match went from 0.52 to 0.62. It's saved in a backup; the app currently runs the transcript-aligned version.
- **Expressions and motion:** the 0–9 codes drive real facial muscle shapes (for example, sadness is the inner brows up and the mouth corners down), plus nods, head shakes and a confused tilt, in a clinic room with a table, cards and a mug.

So the trade-off is clear: **HeyGen looks real but we can't direct it. The 3D patient is fully directable, but doesn't look real.**"

**8 · Google's own avatar, with our patient's face**
"I also tried Gemini Live Avatar with a custom image of our patient. Google refused: 'Current project is not allowlisted for customized avatar feature.' Custom faces need Google to allowlist the project, and I found no public form for it. Only Google's prebuilt avatars work for us now."

**9 · What I want: a patient who looks real *and* acts**
"What VOICE really needs is a patient who looks real, shows emotion, lip-syncs, sits at a real table, and picks up the cup when the student asks. No product does all of that today. So I read two 2026 papers that come closest." → show the papers slide.

**10 · Paper 1: StreamAvatar (CVPR 2026, Tsinghua and Tencent)**
"**What it does:** from one photo plus live audio, it generates a 720p video of that person talking, and also *listening*: nodding and reacting while the other person speaks. HeyGen doesn't do that.

**How it works:**
- **The base model:** it starts from Alibaba's open Wan2.2 video model, 5 billion parameters.
- **Speed:** they trained a fast copy that needs 3 steps per frame instead of about 50, and makes the video in short chunks, each building on the last, so it can stream.
- **Identity:** a few frames of the original photo stay in its memory the whole time, so the face doesn't drift over a long conversation.
- **Talking vs listening:** the audio of both people goes in, with a label saying who is talking, so it knows when to speak and when to listen.
- **Sharpness:** a final training stage with a judge model keeps the frames sharp and consistent.

**Numbers:** about 1.2 seconds of delay, but on two H800 data-centre GPUs. On a single smaller GPU, a 5-second clip takes 20 seconds, so that's not live.

**What's missing for us:** it only follows audio. No actions like picking up a cup, and no real way to set the emotion."

**11 · Paper 2: the human–object interaction model (arXiv, July 2026, Alibaba Tongyi Lab)**
"**What it does:** you give it a photo of a person, a photo of an object like a cup, and a live video of a *performer* moving. The person in the photo copies the performer, and on the command 'grasp' they pick up the object.

**How it works:**
- **Motion:** separate parts of the model read the performer's body, each hand and the face, so the hands and facial expressions come through in detail.
- **Commands:** a simple switch, 'no contact' or 'grasp', tells it when to hold the object.
- **Training data:** they made 30,000 synthetic training videos with other AI models, and say they'll release that dataset.
- **The base model and speed:** it's built on the same Wan2.2 model, sped up the same way, from 20 steps to 4.

**Numbers:** 25 frames a second at 512 by 512 pixels, about 1 second of delay, on two H100 GPUs. Training took 128 GPUs.

**What's missing for us:** it needs a performer to copy, it only knows two states, and the model isn't released."

**12 · What the papers mean for VOICE**
"Put the two worlds together:
- **The 3D patient performs:** it already has controllable lip sync, expressions and the clinic table, and it could be taught to reach for the cup.
- **A model like paper 2 repaints it:** it would turn that 3D performance into a photoreal patient.

That gives us the control of the 3D patient and the look of HeyGen. But it's untested, the model isn't released, and every session would need data-centre GPUs. So it's a direction to watch, not something to build yet."

**13 · Next steps** → section 5.

---

## 3. Demo (3 minutes)

Don't rely on a live HeyGen session: with 0 credits only the 1-minute sandbox works.

1. **Play the recording,** `docs/HeyGen_LiveAvatar_Test_Ben_2026-11-09.mp4`. Say: "The patient profile is ours, but our chosen avatar needs credits, so I recorded this with HeyGen's free sandbox avatar. Gemini speaks, the face lip-syncs to it, and the transcript under the video is checked against what the avatar actually said."
2. **Show the screenshot** `docs/Maya_Sad_in_VOICE_Live_Lab_2026-11-09.png`: "This is the avatar I picked for the patient, Maya (Sad)."
3. **Show the screenshot** `docs/Maya_Sad_No_Credits_Error_2026-11-09.png`: "And this is what happens when I start it: no credits."
4. *(Optional, if there's time)* **Switch to the 3D patient** in the app and ask one question, to show our own lip sync and expressions. Wear headphones.

**If something breaks:**
- **The page won't load** → the app isn't running. Run `npm start` (section 1).
- **"Could not start" or a Google error** → the token has expired. Get a fresh one (section 1, step 2).
- **No sound on the call** → re-share the screen with computer sound on.

---

## 4. Numbers cheat sheet

| What | Number |
|---|---|
| HeyGen avatar starts speaking | about 1 s after Gemini's first audio (0.7 s head start + rendering) |
| Audio pieces sent to HeyGen | 0.4 s each |
| Reconnect after a dropped HeyGen connection | about 0.4 s |
| HeyGen cost | 1 credit per minute; Essential plan $99 for 1,100 credits (about 18 hours) |
| HeyGen credits on our account | 0 |
| Free sandbox | HeyGen's stock avatar only, about 1 minute per session |
| HeyGen video quality options | 360p, 480p, 720p, 1080p |
| Gemini voice broke at temperature 0.15 | 15 of 15 replies |
| Gemini voice broke at 1.0 and above | 0 |
| 3D lip sync: word-start error | 17 ms median, 57 ms for 90% of words |
| 3D lip sync: lips close on m/b/p words | 98% |
| 3D lip sync: closes by mistake on other words | 1% |
| Transcript lag seen in some sessions | about 1.7 s (the app waits up to 2 s) |
| Learned mouth vs real speakers (lip gap) | 0.52 → 0.62 match |
| StreamAvatar | 720p, about 1.2 s delay, 2 × H800 GPUs |
| Interaction paper | 512 × 512, 25 fps, about 1 s delay, 2 × H100 GPUs, trained on 128 GPUs |

---

## 5. Next steps, and what to ask

**Options to propose:**
1. **Test the real patient avatar:** a small HeyGen top-up to try Maya (Sad) with Maria's profile in a full session.
2. **Ask for Google's allowlist:** could the Google Cloud project admin request custom-avatar access, so Gemini Live Avatar can use our patient's face?
3. **Build the action in 3D:** teach the 3D patient to pick up the cup on request, with Gemini calling a function like `pick_up("cup")`. This works today, at no extra cost.
4. **Watch the papers:** check for the interaction model's release and its dataset, and test the "3D performs, AI repaints" idea when it's possible.

**Questions for the professor:**
1. **Realism or control:** which matters more for students right now, a photoreal face, or a patient we can fully direct (emotions, actions, the cup)?
2. **Budget:** is there money for HeyGen credits, or a custom avatar filmed with an actor?
3. **Google Cloud:** who owns the project, and can they request the custom-avatar allowlist?
4. **GPUs:** is there any university GPU access, if we want to try open models like the papers' base model?

---

## 6. Likely questions, with short answers

- **"Can we make HeyGen's lip sync better?"** "Not directly. LITE mode has no lip-sync settings. We can only send cleaner, steadier audio, which I've done, and pick the video quality."
- **"Can HeyGen show the patient's emotions as they change?"** "No. The expression is baked into the avatar's video. A custom avatar can learn a person's manner, but we still can't switch emotions live."
- **"Why not use Google's avatar instead?"** "Custom faces need an allowlist we don't have. Only the prebuilt avatars work."
- **"Is the key safe?"** "Yes. All keys stay on the server. The browser never sees them."
- **"How real-time are the papers?"** "About 1 to 1.2 seconds of delay, similar to HeyGen, but only on two data-centre GPUs per session."
- **"Can we use the papers' code?"** "StreamAvatar builds on an open model, but the interaction model isn't released. Neither is something we can run on a laptop."
- **"Is Maria clinically accurate?"** "Her behaviour is based on ASHA's description of non-fluent aphasia, but it's my engineering choice and hasn't been clinically reviewed."
