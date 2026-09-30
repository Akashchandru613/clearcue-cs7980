# Gemini Live Avatar for VOICE: presentation script

A page-by-page speaking script for the PDF report `Gemini_Live_Avatar_for_VOICE_Report.pdf` (11 pages).

- **Total time:** about 10 minutes, plus questions.
- **Format:** each page lists a rough time, what to point at, and what to say.
- **Questions:** the "If asked" notes are backup answers, not part of the talk.

---

## Page 1: Title, contents and summary

**Time:** about 1 minute
**Point at:** the title, then the five summary bullets.

> Hi everyone. This is a short research note on Gemini 3.8 Live and its Live Avatar feature, and whether any of it is useful for VOICE.
>
> I built a small test app that runs a VOICE-style patient on Gemini, and I measured how it behaves. The whole report is on this first page in five points.
>
> First, Gemini 3.8 Live is a single model that listens and talks back. There's no separate speech recognition and no separate text-to-speech.
>
> Second, once it's warmed up, the patient answered in about one second.
>
> Third, our patient Ben stayed in character and reacted to cues the way we'd hope.
>
> Fourth, the Live Avatar face looks good, but we can't control it, and it's expensive in bandwidth and cost.
>
> And fifth, my recommendation: try Gemini's voice with our existing Unity patient first, and keep Live Avatar as a separate thing to study.
>
> The small colored tags you'll see throughout matter. "Measured" means I tested it myself. "Google docs" means it's from official documentation. "Reported" means Google announced it, but I haven't verified it.

---

## Page 2: Gemini 3.8 Live, the model

**Time:** about 1 minute
**Point at:** "How it works", "Function calling", "Where available".

> This page is the reference sheet for the model itself. I won't read the whole table, just the rows that matter for us.
>
> The key one is "How it works". The model hears the learner's actual audio. Today in VOICE, the patient only ever sees a transcript from the browser. Here it hears the voice: the pauses, the hesitation, the tone.
>
> It also handles turn-taking by itself. It detects when someone starts and stops talking, and the learner can interrupt the patient.
>
> One thing I found the hard way is in the "Function calling" row. To get our emotion and motion codes out of the model, the function has to be set to "blocking". If it isn't, the model sends the code and then just doesn't speak. That cost me some debugging time, so it's written down here.
>
> Last, the "extended thinking" version of the model isn't available on our project yet.

**If asked: what does audio cost?**
About half a cent per minute in, and about two cents per minute out. That's Google's announced price.

---

## Page 3: Live Avatar and the prebuilt "Ben"

**Time:** about 1 minute
**Point at:** the opening note, then "Where it runs", "What you control", "Price, video".

> This is Live Avatar, the talking face. One quick clarification first: Google's prebuilt avatar is also called Ben. That's a coincidence. It has nothing to do with our Ben. I just used it as the face for our Ben profile.
>
> Three rows matter here.
>
> First, it only runs on Google Cloud's Agent Platform. A normal Gemini API key doesn't give you the avatar. That's why we needed the service account and the admin's help.
>
> Second, "What you control". We can choose the avatar, the voice and the instructions. We can't tell the face what to do. There's no way to say "look in pain" or "nod". The model decides that.
>
> Third, price. Avatar video works out to roughly 37 cents per minute while the avatar is talking. Compare that with about two cents for audio alone.
>
> Custom faces are possible, but only for allowlisted organizations, and only with consent for whoever's face it is.

---

## Page 4: What we measured

**Time:** about 1.5 minutes
**Point at:** the chart, then the first two findings below the table.

> Now the actual numbers. I ran the same four clinician questions under four setups:
> - our own simple avatar with plain audio, with the emotion codes off and on
> - Google's Live Avatar, with the codes off and on
>
> The bars show the typical response time once a conversation is going. The circles show the very first reply.
>
> Audio-only is quickest, about 0.7 seconds. Turning the emotion codes on adds about four tenths of a second, because the model waits for our app before it speaks.
>
> Live Avatar is only slightly slower once it's running, around 1.2 to 1.3 seconds. But look at the circles on the right. The very first reply took about four seconds, while the video stream started up.
>
> Two caveats. I typed the questions, because my test browser didn't have a microphone. With real speech, the app also waits for you to finish talking, so it will be a bit slower. And this is one session per setup, so treat it as an indication, not a benchmark.

**If asked: what are the token numbers?**
They're for a single turn. A Live Avatar turn used roughly 15 to 30 times the tokens of the same turn with audio only. That gap is almost entirely the video.

---

## Page 5: How the patient behaved

**Time:** about 1 minute
**Point at:** the quotes, then the naming table.

> This is the part I personally found most interesting: how Ben actually sounded.
>
> These quotes are word for word. "Wife... Linda. Forty... yeah... Linda. Two... grandkids." That's telegraphic speech, which is what we'd expect from a moderate Broca's aphasia profile, and he pulled in details from his background on his own.
>
> In the table, I ran a quick picture-naming task. For the key card, he couldn't get it at first. After I gave a phonemic cue, "it starts with a k sound", he worked his way to it: "door... k... k... key." The codes show "processing" and "struggling", which fits.
>
> I want to be careful here. The hidden instructions also told the model the target word, so this doesn't prove it read the picture. And whether this is clinically realistic is a question for an SLP, not for me.

---

## Page 6: VOICE today vs Gemini Live

**Time:** about 1 minute
**Point at:** the two pipeline boxes, then a few table rows.

> This page compares the two architectures.
>
> On top is VOICE today. It's four systems, one after another: browser speech recognition, then OpenAI for the reply and the codes, then ElevenLabs for the voice, then Unity for the face and body.
>
> Below is Gemini Live. It's one model that streams in both directions, and it can send the same emotion codes we already use. After that, any avatar can sit at the end, including our Unity patient.
>
> In the table, I'd point at three rows. "What the patient receives": a transcript versus the actual voice. "Interruptions": not really part of VOICE today, built in with Gemini. And "Hosting": Gemini needs a live, always-open connection, which our current AWS Lambda setup can't hold. That one matters for the engineering cost.

---

## Page 7: Where Gemini Live is better, and where VOICE stays stronger

**Time:** about 1 minute
**Point at:** the left column first, then the right column.

> I tried to keep this page balanced.
>
> On the left, where Gemini is better. It hears the learner directly. Turn-taking feels like a real conversation. The voice carries emotion. It can see the task. And it's one provider instead of three.
>
> On the right, where VOICE is still stronger. And honestly, these are big ones. We control every expression and gesture, and Live Avatar can't be directed at all. We have a full 3D patient with a body and a scene, not just a head. Our characters are ours. And audio-only costs a fraction of avatar video.
>
> One point I want to flag for the research side: data. With Gemini, student audio, and video if we turn on the camera, goes to Google. That needs to go through consent and IRB before anything touches real students.

**If asked: is Gemini faster than VOICE?**
I haven't measured VOICE's own response time yet, so I'm not claiming that. It's on the next-steps list.

---

## Page 8: How VOICE could use it

**Time:** about 1.5 minutes
**Point at:** Option A (the highlighted box), then briefly B and C.

> This is the practical part: three ways we could actually use this.
>
> Option A is my recommendation. We keep the Unity patient, the scenes and the whole task flow, and we just swap the speech chain for Gemini Live. The patient profile prompt stays the same. The emotion and motion codes come back in the same 0-to-9 format, so Unity barely changes. The main new work is a small server that keeps a live connection to Google, plus streaming audio into the WebGL page.
>
> Option B uses Google's Live Avatar face in place of Unity for some assignments. It's quicker to show, but we lose the body, the scenes and the control.
>
> Option C is a research study. We could compare a controllable avatar against Live Avatar, or text-only against camera sensing. That lines up with the avatar experiment idea already in our vault. The test app can run all of those conditions today.
>
> At the bottom is the start of the feature list, which continues on the next page.

---

## Page 9: Features to bring from Live Avatar into VOICE

**Time:** about 1 minute
**Point at:** items 3 and 4, then skim the rest.

> This list is ordered by how much I think it would help learners.
>
> The top two were on the previous page: real conversational turn-taking, and getting our codes before the patient speaks.
>
> I want to highlight items 3 and 4, because neither of them needs Gemini at all. Item 3 is making the patient look alive while it's listening: small nods while the student talks, a "thinking" look while it waits. Live Avatar does this, and our patient mostly freezes. Item 4 is proper lip sync. VOICE already gets timing data back from ElevenLabs, character by character, and the hook to use it in Unity is just empty right now.
>
> The rest are smaller wins that come along with Option A: showing the picture card to the model, an optional camera condition for research, more expressive and multilingual voices, longer sessions, and transcripts of both speakers, which is also useful data for ClearCue.

---

## Page 10: Code contract and open questions

**Time:** about 1 minute
**Point at:** the two code tables briefly, then the open questions.

> These two tables are the emotion and motion codes exactly as VOICE defines them. I used them unchanged. They're here so anyone building Option A knows nothing new is needed on the Unity side.
>
> Below that are the open questions. Here's what I think we should do next:
> - test with a real microphone
> - measure VOICE's current response time, so we have a fair baseline
> - check whether the model really reads the picture cards, by not telling it the answer
> - get an SLP to review how Ben and Maria respond
> - work out what a full study session would cost
>
> And one note for my own project: Google also released a new transcription model they say gets around a four percent error rate. That's a natural system to add to the ClearCue comparison.

---

## Page 11: Sources and closing

**Time:** about 30 seconds
**Point at:** the closing note at the bottom.

> The last page lists all the sources. Google's announcements, the documentation, our vault pages, and my own test runs are all linked.
>
> To close: Gemini Live looks like a real option for VOICE's voice and conversation, and Live Avatar is a good thing to study, but not to build on directly. The numbers here come from single test sessions, so I'd treat them as a starting point.
>
> I'm happy to show the test app live if anyone wants to talk to Ben. Thanks.

---

## Quick facts for questions

| If someone asks… | Short answer |
| :--- | :--- |
| How fast is it? | About 0.7–1.3 s once warmed up, with typed input. The first Live Avatar reply took about 4 s. |
| How much does it cost? | Audio is about 2 cents a minute. Avatar video is about 37 cents per speaking minute (reported price; confirm with Google). |
| Can we control the Live Avatar face? | No. Only the avatar choice, voice, instructions and camera input. |
| Do the VOICE emotion codes still work? | Yes. They arrived with 11 of 12 replies, using the same 0–9 labels. |
| Does it need Google Cloud? | For Live Avatar, yes: Agent Platform with a service account or a sign-in. Audio-only also works with a plain Gemini API key. |
| Where is the test app? | `clearcue-cs7980/voice-gemini-live-lab` |
| Is the patient clinically realistic? | Not established. It looked plausible, but it needs SLP review. |
