# VoViPa: final presentation (CS 7980, 9 Dec 2026)

**Length:** 12 slides, about 14–15 minutes at a calm pace, including about 2.5 minutes of video. For 10 minutes, use the cuts at the end.
**Pace:** slow and clear, about 130 words a minute. Pause after each number.
**Numbers:** all from the final paper (`docs/manuscript/main.pdf`) and the poster.

---

## Before you start

- **Slides:** https://claude.ai/artifact/8QGkTCRSBfV4Pc6XivBRKZ (12 slides). The same script is in each slide’s speaker notes.
- **Videos in the deck** (each starts on a click): slide 5 (two demo clips, sound), slide 6 (the pause before/after, sound — it plays the model alone, then with the pacer), slide 9 (your webcam take, no sound). Check the room’s sound once.
- **Backup:** `docs/VOICE_Live_Lab_Demo_2026-11-23.mp4` (greeting and naming about 0:35–1:20, cup about 3:15–3:45).
- Don’t run a live Vidu session in the talk; the recorded clips show the same thing.
- Have the paper and poster PDFs open for questions. Turn on Focus mode.

---

## Slide 1: Title (20 s)

> Good morning. I’m Akash. My project is VoViPa. It extends V.O.I.C.E., our lab’s virtual-patient platform for speech-language pathology students, with a patient who talks live, a photoreal patient who can act on her table, and coaching for the student.

---

## Slide 2: The problem and three gaps (75 s)

> Aphasia is a language disorder, usually after a stroke: people struggle to find and say words. Speech-language pathology students rarely practice talking with someone who has it before their first real client. Actors are expensive and hard to train for a disorder you recognize by the timing and effort of speech.
>
> Our lab built V.O.I.C.E. for this. In a pilot with 11 students, confidence rose by about one point on a six-point scale, and students who found the patient more realistic gained more. That is where my work starts.
>
> Today a V.O.I.C.E. turn is text in and text out: transcribe, GPT-4o writes, ElevenLabs reads, the 3D lips follow. That loses three things. Timing: the long, uneven pauses of aphasia disappear. Action: she can’t pick up the cup in front of her. And the student: the platform sees only a transcript. Those are my three research questions.

---

## Slide 3: How we got here (3D → HeyGen → Vidu, timeline) (60 s)

> This is how we got here, in eight weeks. In mid-October I built the live voice: a relay to Gemini Live, with Maria and Ben as patients. Then 3D patients with lip sync, on the left. Full control of the body, but she looks animated.
>
> The first real-microphone test, on 19 and 20 October, found broken audio in more than half the replies, while the transcript looked fine. By mid-November we had traced it to the sampling temperature, and the same live service was connected to the team’s Unity project.
>
> In November we tried HeyGen, in the middle: photoreal, but only stock faces, and it can only talk. On 16 November we moved to Vidu, on the right: Maria herself, animated from one photograph, and she can act on her table. The object study the next week found and fixed the phantom cups. The last stretch was the student side: I recorded myself on the webcam to tune the movement tracker, and we built the class views. The red points are problems we only found by measuring.

---

## Slide 4: What we built (65 s)

> This is the architecture. One live model, Gemini 3.8 Live, hears the student and speaks as the patient, so there is no separate transcription and voice step. Our patient is Maria, 68, with severe non-fluent aphasia and apraxia of speech. She answers in one to four words.
>
> In the middle is a small Node.js relay. It keeps the API keys off the browser, and it shapes the model’s audio before the avatar plays it. I’ll come back to why that matters. The avatar can be a photoreal Vidu S2 video made from one photograph, a HeyGen or Google avatar, the 3D character, or a simple 2D face.
>
> Everything that analyzes the student live, the pace, the face and the movement, runs in the student’s own browser. And V.O.I.C.E. can embed the whole thing as one frame.

---

## Slide 5: Demo: two recorded clips (about 2 min with both clips)

> Click the left clip; it has sound.
>
> Here is Maria in a live session; the student is a test voice. Listen to her answers: “tired… uh… words… hard.” Short, effortful, with long gaps. Those gaps come from our relay; I’ll show you how in a minute. Then the naming task: the student shows a picture and gives cues, and she gets to “shirt”. The task panel logs it as correct after a cue, for the instructor.
>
> [Click the right clip.] Now the student asks her to pick up the cup, and she does, slowly, and puts it back. The model calls a function, handle_object, and that becomes a short description of her movement for the video model.
>
*If the sound is weak in the room, pause and read her lines from the slide.*


---

## Slide 6: RQ1: temperature, and pauses before/after (clip with sound) (about 100 s with the 21 s clip)

> The first lesson was that failures hide. At low sampling temperatures, which people often recommend for consistent output, most replies came out as a steady tone or silence, while the transcript looked perfectly normal. At 0.15, all 15 broke; from 1.0 up, none did. At 2.0 her words fell apart, so the relay keeps it between 1.0 and 1.5. We found this because one browser had saved a low setting and failed every session.
>
> Second, pauses. [Click the clip.] This is the same reply twice. First the model alone: every pause is short and even, about 0.65 seconds on average, shorter even than healthy speakers. Then with our pacer: the relay holds each pause and releases it 1.6 to 2.6 times longer, at random. The average becomes 1.33 seconds, close to the 1.3 reported for aphasia. That is the average only; clinicians still need to listen to it.
>
> Third, staying in role: she sometimes added “this is not medical advice”. One prompt rule took it from 2 of 21 replies to none, and the relay filters the phrase as a backup. (If asked about latency: in Unity the first audio came 0.5 to 0.85 seconds after the talk key.)

---

## Slide 7: RQ2: pick-up before/after (70 s)

> For RQ2, Maria sits at a table with real objects in her photo: a cup, a pen, tissues, a clipboard. Gemini Flash finds each object, and when the student asks, she calls a function to handle it.
>
> The obvious way was Vidu’s own object-picture feature, where you give it a picture of the object. On the left: in 0 of 3 cycles did she lift the real cup. Every time it drew a new, oversized cup in front of her. On the right is what worked: describing her own movement, which hand, how she holds it, where it is, and that she puts it back. Real pick-ups in 3 of 3, and a Gemini judge rated it a bit more realistic.
>
> One practical number: a live Vidu patient costs about 18 dollars an hour.

---

## Slide 8: RQ2: reset and tremor before/after (60 s)

> Once single pick-ups worked, we tried every object, one after another, and new problems came up. On the left, top: without a reset, a stuck action spoils the next one. The tissue in her hand turned into the stethoscope. So after each action, once she has put the object back, she returns to her starting pose. Bottom: with the reset, the real cup, lifted and set back on its spot.
>
> On the right: words like “trembling” or “slowly” changed nothing in Vidu’s video, so the page draws a tremor on her hand and whatever she holds, at about five hertz. It’s subtle, about half a centimeter.
>
> The honest limit: the reset fixes her pose, not an object Vidu has already invented, and objects near the edges of the picture are still unreliable. The cup, the pen and the clipboard work.

---

## Slide 9: RQ3: pace, and your webcam movement clip (about 110 s with the 35 s clip)

> For the student, first pace. The browser counts syllables from the microphone. If the last five seconds of speech reach 4.6 syllables a second, the student sees “Try speaking a little more slowly”. I picked 4.6 with seven synthetic voices: it never fired at a normal pace, up to 160 words a minute, and fired for every voice at 260. Slowing down helps people with aphasia understand. The prompt shows at most once every 20 seconds.
>
> Then movement, with MediaPipe on the webcam: looking away, leaning in or back, nods, shakes, gestures and pointing, each measured against the student’s own usual position. [Click the clip.] This is me, following 25 prompts on my laptop. The prompt is at the top; the red label is what the tracker reported.
>
> On scripted 3D performances it passed all 248 checks. But my first webcam take passed only 18 of 31, and every failure was something real people do: a nod that gets smaller got split in two, a waving hand blurs so MediaPipe loses it, and leaning in changes the head angle so it looks like looking down. After fixing those, the tuned take passed 28 of 28, and the second take, in dim light, which I never tuned on, passed 25 of 28.

---

## Slide 10: Facial expression, the weakest part (65 s)

> Facial expression is our weakest result, and I want to be honest about it. On actors the model never saw, it labeled 60 percent of clips correctly, against 75 percent for human raters on the same silent videos.
>
> We designed it to prefer neutral, because telling a student they look angry when they don’t is worse than missing an expression. So it misses many sad and surprised faces, but when it does say something other than neutral, it’s usually right.
>
> For the patient’s comfort the coarser question matters more: does the student look warm, neutral or tense? There it’s right 72 percent of the time, and it almost never reads a tense face as warm. That’s why it’s shown as an estimate of what the face shows, not what the student feels, and the labels go to the instructor, not live to the student.
>
*If asked: the model the app ships, fitted on four actors, scores 59%.*


---

## Slide 11: What the student and the instructor see (70 s)

> This is how it’s used in a class. The instructor gives each student a personal link and sets up the assignment. On that link the student sees only the patient, the task and later their grade. During the session they see just the pace prompt, a short smile prompt, and a hint to log a gesture as a cue. This screenshot is from a live session: the item is drawn on the card on Maria’s table.
>
> Expression and movement are recorded, not shown live. After the student submits, the instructor’s page shows the recording, these measures, the task items and the transcript. This screenshot is from our offline test. Gemini Flash also reads a written record of the session, no video, and drafts feedback and rubric scores. The instructor edits it and releases the grade. In a test session where I planted mistakes, the draft flagged every one. But that is one session, not an evaluation, and we haven’t evaluated these drafts yet.

---

## Slide 12: Lessons, limits, next steps, thanks (60 s)

> The most useful findings were accidents. A low temperature broke the voice. The feature that looked made for our purpose, the object picture, caused the phantom cups. Leaning, a sign of attention, distorted the head angles. None of these showed up in a log or a transcript; we found each by measuring the end result directly.
>
> The limits are clear. These are test benches, not a study: no SLP students, faculty or people with aphasia have used it yet. Several tests are small, and the webcam data is mine. And class use needs consent, because we record students.
>
> Next is the study this is built for, with SLP students and faculty; clinicians rating the pauses and the voice; a patient-comfort score; and the same live service for Evelyn in Unity.
>
> To sum up: a live model can carry the timing of non-fluent speech once its failure modes are controlled, a photoreal patient can act on her table within limits we measured, and the student’s pace and behavior can be measured in the browser. Thank you, and I’m happy to take questions.

---

## Likely questions (short answers)

**Why Gemini Live and not the current GPT pipeline?**
One model hears and speaks, so the reply starts while it's being generated, and the student can interrupt her mid-word. The text pipeline can't start speaking until the text is done, and its voice evens out the pauses.

**How realistic is Maria really? Did clinicians check?**
Not yet. That's the first limit I named. The pause averages match published data, but clinicians need to rate it. That's the next study.

**Why not lower the temperature for consistency?**
At low temperatures the audio broke: a steady tone or silence under a normal transcript. 12 to 15 of 15 replies at 0.5 and below. From 1.0 up, none.

**What's the latency?**
In Unity, Evelyn's first audio arrived 0.5 to 0.85 seconds after the student released the key. That's slow for a fluent speaker, but for a patient who needs time to start a reply, it fits.

**How much does it cost?**
The photoreal video is the main cost: Vidu charges one credit a second, about US$18 per live hour. Each of our object test rounds used 246 credits, about US$1.23. The 3D and 2D patients have no video cost, so a course can use Vidu where realism matters most.

**What about phantom objects?**
Describing her movement instead of showing a picture fixed the pick-ups (3 of 3), and resetting her pose stopped objects turning into each other. Objects at the edge of the picture still fail sometimes. A real fix would be drawing the objects ourselves on top of the video.

**Is the student's video sent anywhere?**
The face, pace and movement analysis runs in the browser, and the camera picture isn't sent for it. The session recording is uploaded for the instructor, and the AI grading reads a text record, not the video. An option that is off by default can send the video too.

**60% for expressions seems low. Is it useful?**
It's the weakest part, and we say so. It prefers neutral on purpose, so its non-neutral labels are mostly right. The warm/neutral/tense grouping is 72% right and almost never calls a tense face warm. It's never shown live to the student and isn't meant to grade them on its own.

**Does the AI decide the grade?**
No. It drafts feedback and rubric scores; the instructor edits and releases the grade. We haven't evaluated the drafts yet.

**How does the movement tracker handle different cameras?**
Everything is measured against the student's own usual position, the median of the last minute, so it works with the camera above, below or beside the screen.

---


## 10-minute version

- Slide 2: keep only the pilot sentence and the three gaps; point at the RQs instead of reading them.
- Slide 3: one sentence per patient picture; skip the timeline details.
- Slide 5: play only the cup clip (right), or stop the naming clip after “shirt”.
- Slide 6: play the pause clip, skip the disclaimer paragraph.
- Slide 8: skip it, or one sentence: “A reset after each action stopped objects turning into each other, and we draw the tremor ourselves.”
- Slide 9: play the clip, then only: “248 of 248 on 3D runs; my own take went from 18 of 31 to 28 of 28, and the held-out dim-light take passed 25 of 28.”
- Slide 10: first and last paragraphs only.

If you run over in the room, slides 8 and 10 are the safest to shorten. Don’t cut slide 11: the grading page is what makes it usable in a class.
