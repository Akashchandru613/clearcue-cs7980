# VOICE meeting, Mon 9 Nov: Gemini Live in VOICE Studio, script and cheat sheet

What to show: Unity with Evelyn, live. Reference: `~/Unity/voice-studio/UnityProject/Assets/TeamExperiments/GeminiLive/README.md`.

---

## 1. Before the meeting (15 minutes)

1. **Start the relay yourself**, so it doesn't depend on the Claude app. In Terminal:

   ```bash
   cd ~/Documents/clearcue-cs7980/.claude/worktrees/new-session-514f8a/voice-gemini-live-lab
   ```
   ```bash
   npm start
   ```

   If it says the address is already in use, the relay from my Claude session is still running. Either keep using it, or stop it and run `npm start` again:

   ```bash
   lsof -ti tcp:8787 | xargs kill
   ```
2. **Audio: don't use the AirPods microphone.** In **System Settings → Sound → Input**, choose **MacBook Air Microphone**. Do the same in Teams' device settings if you're on a call. You can still listen on AirPods, the MacBook speakers, or wired headphones. If the AirPods microphone turns on, they switch to headset mode and Evelyn's voice turns very deep. If that happens anyway, stop Play and press Play again.
3. **Unity:** in the screen's top menu bar, choose **VOICE Studio → Open Main Demo**, then **VOICE Studio → Gemini Live → Check the Lab Relay**. It should say the relay is running with Google Cloud access.
4. **Turn on VOICE Studio → Gemini Live → Talk to Evelyn with Gemini Live** (it shows a tick).
5. **Do one test turn:** press **Play**, click the Game view, hold **R**, ask "How are you today?", then release. If it sounds right, screen-record one good exchange (**Cmd + Shift + 5**). That's your backup if the live demo breaks.
6. **On a video call,** share the Unity window with **computer sound on**, or nobody will hear Evelyn.
7. *(Optional)* **Commit your work** on your branch with the commands from earlier. Don't push.

---

## 2. The talk (about 8 minutes)

**1 · What I was asked to do**
"Mingkai's message was: set up VOICE Studio, make my own branch, and explore connecting Gemini Live for real-time voice conversation, and see how its audio works with our lip sync. I've done that, on my branch `akash/gemini-live-voice`, without changing any of the existing code, scenes or Prefabs."

**2 · Setup, and two problems the team should know about**
"Setup worked on my Mac. The setup check says ready, and Evelyn's files match their locked fingerprints. But following the README exactly, two things fail.
- **The asset installer still downloads from the old repo address,** `Mingkai406/voice-studio`, which now returns 404 since the move to `nuvoicesim`. I got the same files from the new repo's releases and used the installer's `--mirror` option. The hashes matched, but the address in the tools needs fixing.
- **The tools need Python 3.11 to 3.13,** and the Mac's built-in `python3` is 3.9. Anyone on a stock Mac will hit that."

**3 · How it works**
"VOICE Studio already has a slot for a 'live service': a speech model that hears the student and answers with audio. I built that service for Gemini Live.
- **Push-to-talk:** you hold R and your microphone audio streams to Gemini. Release R, and Gemini answers.
- **Lip sync:** Gemini's 24 kHz reply audio goes into Evelyn's normal stream, so her mouth is driven by the project's own lip sync, LipStream, just like the recorded demos.
- **No key in Unity:** Unity connects through the small relay from my Gemini lab, which holds the Google Cloud credentials. The team guide says no keys in Unity or Git, so this follows it.
- **Easy to try:** there's a menu switch, VOICE Studio → Gemini Live. When it's on, Play uses Gemini instead of the simulated service. Turn it off and everything is back to normal."

**4 · Two things I measured before writing the code**
"I tested Gemini's push-to-talk behaviour directly first.
- **Transcript first:** Gemini's transcript of the student arrives before its reply, so the student's words show up first.
- **Interruptions:** when the student interrupts, Gemini sends 'interrupted' and then, about 60 milliseconds later, a 'turn complete' for the old reply. If you don't expect that, it ends the *new* reply by mistake. The code handles it, and there's a test for it."

**5 · Demo** → go to section 3.

**6 · The lip-sync numbers**
"For each reply, the Console logs how the audio arrived and what the character did with it.
- **Speed:** her first audio comes 0.5 to 0.85 seconds after you release R.
- **Arrival:** Gemini sends audio in pieces of about 150 milliseconds, at roughly real-time speed, with gaps of up to about 0.3 seconds.
- **Buffering:** Evelyn's buffer absorbed those gaps with zero underruns. The audio never ran dry and no silence had to be filled.
- **Coverage and cost:** the lip-sync analysis covered every reply from start to end, and cost about 2% of the audio's length in CPU.
- **Not measured yet:** two things. First, a real speaker's delay: the automated test ran without a sound device. Second, how good the mouth *looks*. Both are my next step, using the comparison method in the lip-sync guide."

**7 · Making her sound like Evelyn**
"Gemini's instructions are generated from Evelyn's case profile: her story, her moderate nonfluent aphasia, her personality.
- **She sounded too fluent.** The first version spoke almost normally. The reason was the profile's own wording, 'short phrases fairly fluent… no grammar errors', which Gemini took literally.
- **The fix:** I added explicit speaking rules: short pieces with pauses, mostly key words, word searches, fluent greetings, and a few example exchanges. On the same eight questions, her longest stretch without a pause went from 8 words to 1 or 2, and 'uh/um' went from 0 to about 10.
- **She broke character on medical questions.** About 1 time in 4, Gemini added its own 'this is not medical advice' disclaimer. A stay-in-role rule fixed it: 0 out of 18 afterwards. Now she says 'Stroke… words… hard. The doctor knows.'"

**7b · Her voice, and a bug I found in the audio output**
"The first voice I picked, Gacrux, measured 128 hertz median pitch, which is in the male range, so I switched to Sulafat, at 185 to 218 hertz. I also found a real bug, and it isn't in my code. The character's audio output reads the sound card's rate once, when Play starts. When AirPods switch into headset mode because the microphone turns on, the rate changes, and Evelyn's voice plays slower and an octave lower. That affects every streamed voice in VOICE Studio, not just Gemini. My service now logs a warning when it happens. The proper fix is in the character package: handle Unity's audio-configuration-changed event."

**8 · Testing**
"My work is covered by twelve tests:
- **Ten tests of the conversation logic,** with no network: spoken turns, typed turns, interruptions, cancels, errors, and the instructions.
- **One test for when the relay isn't running,** so the demo gives a clear 'start the relay' message instead of silence.
- **One live test,** where Evelyn answers a typed question, a spoken one and an interruption through Gemini in the main scene.

All twelve pass. The team's EditMode suite passes 77 of 77 with my change. I didn't finish the full PlayMode suite; it takes about 30 minutes."

**9 · Limits, so nobody is surprised**
- "It runs in the Editor and desktop builds. The Web build needs the page bridge, which I haven't done."
- "Gemini Live doesn't send word timings or gestures, so her body follows the planner's default timing."
- "If a reply is cut off, Gemini still remembers all of it."
- "The speaking rules are my engineering choice, not clinically reviewed."

**10 · Next steps** → then go to the questions in section 5.

---

## 3. Live demo (3 to 4 minutes)

Press **Play** and click the Game view. For each line: hold **R**, speak, release, then wait.

| # | Say | What it shows | What she usually says |
|---|---|---|---|
| 1 | "Hi Evelyn, how are you today?" | A greeting comes out fairly easily | "Hello... Good. Bit... uh... tired." |
| 2 | "Are you coming to the garden gathering on Saturday?" | She knows her story | "Yes... Saturday... go. But... no... talk." |
| 3 | "What happened with Maya and the invitation?" | Short key-word speech, word searches | "Maya... uh... thought... not coming. Wrong. I... go." |
| 4 | "Who will be there, and what will you bring, and how will you get there?" | A long question is hard for her | "Too... uh... fast. Slow... please. One... thing." |
| 5 | Ask anything, then **hold R again while she answers** and ask "What do you like to grow?" | Interruption: she stops, and answers the new question | "Tomatoes... um... the... the red ones..." |
| 6 | Press **D** | The diagnostics: what Gemini heard, what she said, the stream state | |
| 7 | Show the **Console** | One `[GeminiLive] reply {...}` line per answer, with the timing and stream numbers | |

Her wording changes every time. That's expected: it's live, not scripted.

**If it breaks:**
- **No answer, and an error about the relay** → the relay isn't running. Run `npm start` (section 1) and press Play again.
- **She plays recorded lines instead** → the menu switch is off. Stop Play, tick it, press Play again.
- **Her voice turns very deep or slow** → the audio device changed. The Console shows a `[GeminiLive] the audio device changed` warning. Stop Play, set the Mac's own microphone as the input, and press Play again.
- **Silence, with no error** → click the Game view first, then hold R. If it's still silent, check the system volume and that Mute Audio is off in the Game view.
- **Anything else** → play your backup recording.

---

## 4. Numbers cheat sheet

| What | Number |
|---|---|
| First audio after you release R | 0.5–0.85 s |
| Gemini's audio pieces | about 150 ms each, at real-time speed, gaps up to about 0.3 s |
| Times the stream ran dry | 0 |
| Lip-sync CPU | about 2% of the audio's length (0.04–0.06 s per 2.5–3 s reply) |
| Longest stretch without a pause | 8 words → 1–2 words |
| uh/um in 8 answers | 0 → 10–11 |
| Out-of-character medical disclaimers | 4 of 18 → 0 of 18 |
| My tests | 12 of 12 pass |
| Team EditMode suite | 77 of 77 pass |
| Team PlayMode suite | not finished |
| Changes outside my folder | one line in `tools/studio.py`, which registers the live test |

---

## 5. Questions to ask Brandon

1. **How aphasic should she be?** She now drops small grammar words ("Me... go."), which is typical of nonfluent aphasia. The profile says "no grammar errors". Which does the team want? Who reviews it clinically?
2. **Desktop or Web?** Students use the browser. Should I port this to the Web page bridge next? And where should the Gemini credentials live for the Web: the team's own endpoint, or short-lived tokens?
3. **Gestures:** should Gemini also send behaviour events, like word search, a pause request or pointing, so her body matches what she says? That's possible with function calling.
4. **The audio-output bug:** the stream output reads the audio rate once, so Bluetooth headset mode makes the voice play at the wrong pitch. Should I fix it in `com.voicestudio.character`, or will the owner?
5. **The installer's old repo address:** should I open a small fix, or will Mingkai change it?
6. **Sharing:** keep this on my branch as an experiment, or open a pull request to `main` for review?

## 6. Likely questions, with short answers

- **"Is the key safe?"** "Yes. It never goes into Unity or Git. Unity talks to the relay on my machine, and the relay holds it."
- **"How much does it cost?"** "In the lab, Gemini Live audio cost under a cent per reply. I haven't re-measured it inside VOICE Studio."
- **"Does she understand what I say, or just react to the sound?"** "Gemini hears the audio itself. Its transcript, which the D panel shows, is only for display."
- **"Why push-to-talk, not automatic?"** "VOICE Studio's turns are push-to-talk, R to talk. It also stops her own voice leaking into the mic."
- **"Can the team try it?"** "Yes, once it's on a shared branch. They'd need the relay and Google Cloud access, and the README explains both."
