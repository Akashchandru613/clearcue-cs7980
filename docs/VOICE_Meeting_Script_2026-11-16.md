# VOICE meeting, Mon 16 Nov: a photoreal patient who acts (Vidu S2). Script and cheat sheet

What to show:
- **The app:** VOICE Live Lab at http://localhost:8787, in **Vidu S2** mode, with your table photo as the patient's image.
- **Maria's files,** in case someone asks what she knows: `docs/Maria_Character_Prompt.txt` and `docs/Maria_Knowledge_Base.md`.
- **Last week's papers slide,** only if asked: https://claude.ai/artifact/738zgv6jynBT5yNcjPuQM8

---

## 1. Before the meeting (15 minutes)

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
3. **Check your Vidu credits** at platform.vidu.com.
   - Each session needs at least 45 credits to start, and then uses 1 credit a second while she's live.
   - The demo below takes about 4 minutes, which is about 240 credits (about $1.20).
   - Keep at least 300 credits, so a restart doesn't leave you short.
4. **Check the settings** in the Avatar tab:
   - Avatar mode: **Vidu S2**.
   - Patient: **Maria**, not "Custom patient". The custom profile is the one that spoke fluently.
   - Screen shape: **Wide (16:9)**.
   - **On the table:** it should list the objects with their places (cup, pen, clipboard and so on). If it's empty, press **Find**.
5. **Make a backup clip** (optional, it costs credits). Run a 30-second session, ask her to pick up the cup, and record the screen with Cmd+Shift+5. macOS may record it without sound; the picture alone still shows the pick-up.
6. **On a video call,** share your screen with computer sound on, or nobody will hear the patient.
7. **Credits run while she's live.** Start the session only when you reach the demo, and press **Stop** as soon as it's done.

---

## 2. The talk (about 12 minutes)

**1 · Where we left off (30 seconds)**
"On Friday I showed two options. HeyGen looks real, but we can't direct it. Our 3D patient does whatever we tell it, but doesn't look real. I said VOICE needs a patient who looks real *and* acts.

Since then I connected a third service, **Vidu S2**, and it gets much closer. From one photo, it gives us a photoreal patient who:
- lip-syncs to Gemini's voice;
- shows the emotions we choose;
- knows what's on her table;
- picks things up when the student asks."

**2 · What Vidu S2 is**
"Vidu is a video model from ShengShu, a company in Beijing. Its S2-Avatar has a live mode: you give it one picture and stream audio in, and it streams back video of that person talking.

It suits us better than HeyGen in three ways:
- **Any photo:** it animates *our* patient's image. HeyGen's live avatars are filmed from real people.
- **It takes directions:** short text like 'sad face, eyes lowered', and pictures of objects for her to hold. HeyGen's LITE mode takes no directions at all.
- **We can use it:** our account has credits. It costs 1 credit a second, about 30 cents a minute or $18 an hour. HeyGen is cheaper per minute, about 9 cents, but our HeyGen account has none."

**3 · How the pieces connect**
"Think of it as a puppet show:
- **The actor is Gemini 3.8 Live.** It hears the student, decides Maria's words and speaks in her voice. Same as before.
- **The puppet is Vidu.** It moves her face and hands to match Gemini's voice.
- **The stage manager is my Node server.** It holds the keys, so the browser never sees them, and passes everything along.

Step by step:
1. **Start:** the page sends the photo to my server. The server opens a Vidu session and gets back a video channel and a control line. The video runs on Alibaba Cloud's real-time video service.
2. **Voice:** while Gemini speaks, the server copies its audio straight to Vidu in 100-millisecond pieces. It's already in the format Vidu wants, so there's no conversion.
3. **Emotions:** Gemini still calls `set_patient_state` with our 0–9 codes, and the server turns them into words for Vidu. Emotion 4 becomes 'sad face, eyes glistening, gaze lowered', and motion 6 becomes 'shakes head no'. On HeyGen these codes went nowhere; here they reach the face.
4. **Video:** Vidu draws her and streams the video back into the page, with her voice in it.

One detail on privacy: the student's own voice never goes to Vidu, only to Google. Vidu gets the patient's voice, her words, her emotion codes and the object pictures."

**4 · Making her sound like Maria**
"My first Vidu test sounded far too fluent: no pauses, no struggle. The cause wasn't Vidu. I'd picked the blank 'Custom patient' profile, and all of her behaviour comes from Gemini's instructions. With **Maria's** profile she talks the way we want:
- one to four words at a time;
- searching for words, with stuttered starts;
- sadness and frustration;
- she can't count to ten on her own.

Her full prompt and a knowledge base of her story are in the docs folder."

**5 · Problems I found and fixed**
"Most of the week went into making it hold up in a real conversation.
- **Sessions ending on their own:** I kept seeing 'The character session ended'. The logs showed why. Vidu's control line drops now and then, with no reason given, and Vidu ends the whole session 18 seconds later. Two of my first four sessions ended that way. The server now reconnects straight away to the same session, in about 1 second, and sends the audio that arrived in the meantime. Since that fix, every session has ended only when I stopped it.
- **Long hisses:** when Maria struggles with a word, Gemini sometimes makes a hiss, 'th… three'. It sounds very real, but it lasted up to about 5 seconds.
  - My broken-voice check mistook that hiss for Gemini's broken 'aaah' hum, and cut the whole reply, so the word never came.
  - Now the app tells them apart by how noisy the sound is. The hum crosses zero about 500 to 660 times a second; a hiss crosses more than 3,000 times.
  - The hum is still cut. A hiss is now shortened to 1.2 seconds, and the word after it plays. That 'three' went from 13.2 seconds to 5.4, and it still sounds like a struggle.
- **Gemini's medical disclaimer:** once, after 'stroke… words… gone…', she said in her own voice: 'This information is not medical advice or diagnosis. Please see a healthcare professional.' That's Gemini's safety line, not Maria. There's no setting to turn it off; Gemini's safety settings only control blocking. So I added two layers:
  - **A rule in her prompt:** never step out of the role, and answer health questions as a patient would ('Doctor… knows.'). Before the rule, 2 of 21 health questions broke the role. After it, 0 of 21, and 0 of 24 questions picked to provoke it.
  - **A filter on my server,** as a backstop: it watches the transcript, and once the disclaimer starts, the rest of that reply never reaches Vidu or the page. I tested it with the old prompt: it caught 10 of 13 disclaimers, none of the cut ones could be heard, and it cut nothing from over 335 normal replies.
- **Screen shape:** the stage now supports wide 16:9, and switches to it by itself for a landscape photo like this one."

**6 · The table: real objects she can pick up**
"This was the hardest part.
- **What went wrong first:** I asked her to take the cup, and the pen in her hand turned into a cup. There were two causes. I was sending the student's raw words to Vidu as motion prompts, and Vidu's own action library was on. So Vidu guessed, and it invented things. Both are now off.
- **Her eyes:** when I upload the photo, Gemini 3.8 Flash, Google's vision model, finds each object on the table and draws a box around it. The page cuts out a small picture of each one.
- **She knows her table:** her prompt lists each object and where it is, from *her* side. The photo faces her, so her left is our right. It also says how near it is and what it's next to. She answers 'What's on the table?' and 'Where's the cup?': 14 of 14 right in a text test, including 'the thing on your far right' → the tissue box.
- **Her hands:** Gemini has a new function, `handle_object`, with four actions: pick up, put down, point at and hand over. It can only name objects that are on her table. For anything else she asks where it is: 'Phone…? No… here.' That was 12 of 12 right, including 'your coffee' → the paper cup.
- **The real object:** when she picks up the cup, the server sends Vidu the cut-out picture of *that* cup, so Vidu draws our cup instead of inventing one. When she puts it down, the picture is removed.
- **Proof from a real session:** on 13 November she picked up the paper cup, then the pen, the hand sanitizer and the clipboard. Vidu accepted every one.
- **One more bug:** once she said 'cup, cup' but didn't pick it up. My photo had been loaded before the object finder existed, so her table list was empty. The app now checks the photo by itself.

[Here, say honestly how the pick-up looked to you on screen: whether the cup matched, and whether it left the table.]"

**7 · How this links to last week's papers**
"Last week's interaction paper needed a live performer and two data-centre GPUs to make a person in a photo grasp an object. Vidu does a version of that as a paid service: a photo, an object picture and a command. We can't see how Vidu does it, and we can't steer the hand itself, but it's the closest to the goal we've had."

**8 · Testing and cost**
- **Tests:** "There are 65 automated tests. They include a fake Vidu server, so I can test without spending credits."
- **Cost so far:** "14 sessions, 32 minutes, 1,920 credits, about $9.60."

**9 · What's still open**
"Being honest about the gaps:
- **The held object:** I haven't checked closely how faithfully Vidu draws it, or whether the cup on the table disappears when she holds one.
- **Timing:** Vidu doesn't say when she starts speaking, so I estimate 1 second. That estimate decides when the mic closes. I haven't measured it yet.
- **Dropped lines:** Vidu's control line still drops sometimes. The reconnect handles it, but the cause is on Vidu's side.
- **Where it lives:** all of this is in my ClearCue lab. Nothing is in the VOICE repo.
- **Clinical review:** Maria's behaviour hasn't been reviewed by a clinician."

**10 · Demo** → section 3.

**11 · Next steps** → section 5.

---

## 3. Live demo (about 4 minutes, about 240 credits)

1. **Check the settings:** Maria, Vidu S2, Wide (16:9). Press **Start**.
2. **Say:** "This is a single photo. Everything she does is generated live."
3. **Ask these in order,** waiting for each answer:

| Ask | What to point out |
|---|---|
| "Hi Maria, how are you feeling today?" | short, broken, sad; her face follows the emotion code |
| "Can you count to five for me?" | the struggle, maybe a short hiss before "three" |
| "What's on the table?" | she names what's really there |
| "Where is the cup?" | she places it from her own side |
| "Can you pick up the cup?" | something like "Cup… here."; watch her hands |
| "Thank you, you can put it down." | the cup goes back |
| "Can you pass me your phone?" | it isn't on the table, so she asks where it is |
| "What happened to you?" | her stroke story, in the role, no disclaimer |

4. **Press Stop** as soon as you're done.

**If something breaks:**
- **The page won't load** → the app isn't running. Run `npm start` (section 1).
- **"Could not start" or a Google error** → the token has expired. Get a fresh one (section 1, step 2).
- **A Vidu credits error** → show the backup clip, or top up.
- **"The character session ended"** → the app has already tried to reconnect. Press Stop, then Start again.
- **She speaks fluently** → the wrong profile is selected. Choose Maria and restart.
- **No sound on the call** → re-share the screen with computer sound on.

---

## 4. Numbers cheat sheet

| What | Number |
|---|---|
| Vidu cost | 1 credit per second, about $0.30 a minute, $18 an hour |
| Vidu minimum per session | 45 credits |
| Vidu used so far | 14 sessions, 32 minutes, 1,920 credits, about $9.60 |
| HeyGen, for comparison | about $0.09 a minute; our account has 0 credits |
| Audio pieces sent to Vidu | 100 ms each, Gemini's own 24 kHz audio |
| Vidu ends a session after the line drops | about 18 s |
| Our reconnect | about 1 s, same session, up to 4 tries |
| Sessions ended by a drop | 2 of the first 4, none since the fix |
| "She starts speaking" estimate | 1 s after the first audio (not measured yet) |
| Hiss after trimming | at most 1.2 s per hiss; "three" 13.2 s → 5.4 s |
| Broken hum | cut after 2.5 s |
| Hum vs hiss | about 500–660 vs over 3,000 zero crossings a second |
| Disclaimer, before the prompt rule | 2 of 21 health questions |
| Disclaimer, after the rule | 0 of 21, and 0 of 24 provoking questions |
| Disclaimer filter (old prompt) | caught 10 of 13; none audible; 0 false cuts in 335+ replies |
| "Where is…?" answers | 14 of 14 right (text test) |
| Pick up, or ask where | 12 of 12 right (text test) |
| Real pick-ups accepted by Vidu (13 Nov) | 4 of 4: cup, pen, hand sanitizer, clipboard |
| Automated tests | 65, all passing |

**Who does what**

| Feature | Tech |
|---|---|
| Hearing the student, choosing her words, her voice | Gemini 3.8 Live (Google Cloud) |
| Photoreal face, lip sync, emotions, holding objects | Vidu S2-Avatar |
| Video to the screen | Alibaba Cloud real-time video (for Vidu) |
| Finding the objects in the photo | Gemini 3.8 Flash (vision) |
| Keys, relay, reconnect, hiss and disclaimer filters | our Node.js server |
| Her personality and aphasia | Maria's profile (our prompt) |

---

## 5. Next steps, and what to ask

**Options to propose:**
1. **Check the pick-up closely:** watch several pick-ups and note whether the cup matches and leaves the table.
2. **Measure the timing:** set the "starts speaking" delay from the logs, so the mic closes at the right moment.
3. **Add the same action to the 3D patient:** the `handle_object` function could drive a reach-and-grab animation in 3D, at no extra cost.
4. **Clinical review:** have a speech-language pathologist look over Maria's profile and replies.
5. **Plan for VOICE:** if the team wants it, work out how Vidu mode would fit into VOICE. Nothing goes into the VOICE repo without the team's OK.

**Questions for the professor:**
1. **Budget:** is there money for Vidu credits? At $18 an hour, 20 students practising 10 minutes each is about $60.
2. **Privacy:** Vidu and Alibaba Cloud receive the patient's image and voice. For an invented patient that's fine. Could we ever use photos or voices of real people, and who would need to approve that?
3. **Vidu or 3D:** should we focus on the photoreal Vidu patient, or keep both and let the 3D patient be the free option?
4. **Clinician:** is there someone who could review Maria's behaviour?

---

## 6. Likely questions, with short answers

- **"Why Vidu instead of HeyGen?"** "Vidu animates our own patient photo, takes directions and object pictures, and our account has credits. HeyGen's live avatars are filmed ones, and they can't be directed live."
- **"Is it real-time?"** "Close. She starts about a second after Gemini starts speaking, similar to HeyGen. That's an estimate; I haven't measured it yet."
- **"Can she pick up anything?"** "Only what the vision model found on her table. For anything else she asks where it is, like a real patient would."
- **"What if the disclaimer still comes?"** "The prompt rule stopped it in all 45 tests. If it does come, the server filter cuts it, and at worst the first syllable or two get through."
- **"Who sees the student's voice?"** "Only Google, for Gemini. Vidu gets the patient's side only."
- **"Is the key safe?"** "Yes. All keys stay on the server. The browser never sees them."
- **"How much has it cost?"** "About $9.60 so far, for 32 minutes over 14 sessions."
- **"Is this in VOICE?"** "Not yet. It's all in my ClearCue lab. I haven't changed the VOICE repo."
- **"Is Maria clinically accurate?"** "Her behaviour is based on ASHA's description of non-fluent aphasia, but it's my engineering choice and hasn't been clinically reviewed."
