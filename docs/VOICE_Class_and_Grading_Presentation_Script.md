# vovipa: student view, instructor view and AI-assisted grading (about 8 minutes)

## Before the meeting (15 minutes)

1. **Start vovipa** in Terminal:

   ```bash
   cd ~/Documents/vovipa && npm start
   ```
2. **Set up the class** at http://localhost:8787/instructor.html:
   - **Assignments:** create "Week 3: object naming with Maria", with Maria, the **3D patient** (free) and **Object naming**. Add a line of instructions, e.g. "Run the object-naming task. Cue before you give her a word."
   - **Students:** add a student (your own name is fine) and click **Copy link**.
3. **Open the student link in a private window** (Cmd+Shift+N). Arrange two windows side by side: the instructor's page (normal window) and the student's (private window).
4. **Do one practice session now**, so a finished example with the AI's analysis is ready.
   - Wear headphones and run three or four picture cards.
   - On purpose, include one good moment (wait, then give a cue) and one weak one (give the answer straight away).
   - End the session. After about 30 seconds the AI's analysis shows on the instructor page.
5. **Backup:** if the live demo fails, use the screenshots in `voice-gemini-live-lab/test-output/classroom-e2e/` (student briefing, review page, released grade).

---

## 1. What changed, and why (45 s)

> At the last meeting, Professor Yoon said the app shows too many controls. So I split it into two views of the same app.
>
> - **The instructor** keeps the full lab and gets a new page, **Class & grading**.
> - **The student** gets a personal link and sees only what practice needs.
>
> The other big change is that students don't get results straight away. The AI drafts an analysis for the instructor, the instructor decides the feedback and the score, and only then does the student see them.

## 2. The flow, end to end (30 s)

> It's five steps:
> 1. The instructor adds students and creates an assignment.
> 2. The student opens their link and practises.
> 3. When they end the session, it's submitted automatically.
> 4. The AI analyses it, and the instructor reviews it and releases a grade.
> 5. The student sees the score and feedback under My grades.

## 3. The instructor's setup (1 min)

**Show:** the instructor page, the **Students** tab, then **Assignments**.

> On the Students tab I add each student by name. Each one gets a personal sign-in link: no passwords. If a link leaks, **New link** makes the old one stop working.
>
> An assignment is what students practise: the patient, the avatar, the task, the tips they see, and instructions in my own words. 3D and 2D are free; the photoreal Vidu patient costs about $18 an hour, so that's the instructor's choice, not the student's.

## 4. The student's view (1.5 min)

**Show:** the private window with the student link.

> This is all a student sees: their name, **Practice** and **My grades**. Before starting, a briefing with the assignment, the patient's background (68, stroke four months ago, severe Broca's aphasia), and a plain statement of what's recorded and who sees it.
>
> During the session they see only the patient, Start, End and Mute, the task card with the cue and outcome buttons, the transcript, and gentle tips like "Try speaking a little more slowly". The setup tabs, the emotion codes, typing and the live expression and movement labels are gone. All of it is still measured in the background, for the instructor and the AI.

**Show:** start a short session, do one picture card, log a cue and an outcome, then **End session**.

> When they end, the session is submitted and they see "Session submitted". No score, no feedback yet.

**Show:** **My grades** → "Awaiting review".

## 5. How the AI analysis works (2 min)

**Show:** the instructor page → **Submissions** → **Review** on the session you prepared.

> Here's the review page. On the left, the recording, the measurements, the task results and the transcript; I can click any time to jump the video there.
>
> On the right is the AI's analysis. Gemini doesn't watch the video. It reads a very detailed written record of the session. It has every line, with how long the student waited after the patient finished and their speaking pace. It also has how the patient looked at each moment, and every nod, head shake, hand gesture and point. Then each time the student looked away or down, leaned in or sat back, their facial expression, and every cue, hint and outcome.

**Show:** open **What the AI read** at the bottom of the analysis.

> This is exactly what it read, so the instructor can check its reasoning.
>
> It scores six skills from 0 to 10, from Supported Conversation for Adults with Aphasia: respect and rapport, clear language, giving the patient time, cueing, task administration and nonverbal communication. Each skill has a reason and timestamped moments. The suggested grade is a weighted average out of 10.
>
> The instructions also tell the AI how much to trust each signal. Movements and gaze are fairly reliable; the expression estimate is right only about 60% of the time, so it mustn't judge on a single expression.

**Show:** expand one skill (e.g. **Giving the patient time**).

> I tested it with real Gemini on a session I wrote with deliberate mistakes. It came back in 25 seconds and suggested 7 out of 10. It praised the empathy and the seven-second wait, and it caught every mistake: saying "cup" instead of cueing, four questions in one breath, and talking over Maria. That one analysis cost about 1.6 cents.

## 6. Grading and release (1 min)

**Show:** the feedback box (pre-filled from the AI's draft) and the score.

> The feedback box is pre-filled with the AI's draft note and its suggested score. I edit them, then **Release to student**. **Save draft** keeps it to myself, and **Withdraw** takes a released grade back.

**Show:** release it, then switch to the student window → **My grades**.

> Now the student sees the score and my feedback, and only that, never the AI's analysis. The server enforces this, not just the page: a student's link can only ever read that student's released grades.

## 7. Cost, privacy and testing (45 s)

> - **Cost:** about 1.5 cents per 10-minute session for the analysis, about 3 cents from January when Google's prices go up. For 25 students with 10 sessions each, that's about $4 a semester. Sending the video too would cost about four times as much, and it would send student video to Google, so it's off. One setting turns it back on.
> - **Privacy:** the recording stays on our server for the instructor. Only the written record goes to Gemini. Student data and grades are never committed to Git.
> - **Testing:** 134 unit tests, a full end-to-end test in the browser (student, submission, analysis, review, release, grade), the hosted copy's keys, and one real Gemini run.

## 8. Next steps, and questions (30 s)

> Next, I'd like to compare the AI's suggested scores with real instructor grades on a few sessions, to see how close they are. Then the patient-comfort score can feed into the same analysis.
>
> Three questions for you:
> 1. Are the six skills and their weights right? They're in one file, easy to change.
> 2. Should students also see the AI's comments after release, or only the instructor's feedback, as now?
> 3. For use inside VOICE: should VOICE's own login tell the lab who the student is, instead of personal links?

---

## How it's built (if someone asks)

| Part | How it works |
|---|---|
| Personal links | Each student gets a random 24-character token in their link (`/?s=…`). The server checks it on every request and on the live voice connection, and compares tokens in constant time. **New link** replaces the token. |
| Instructor access | On a hosted copy, the class page needs the staff key (`&admin=…`). The shared access key alone is not enough. On this computer without keys, whoever uses it is the instructor. |
| Student view | The same app, in student mode. The assignment's setup comes from the server and is never saved in the student's browser. The setup tabs, codes and live labels are hidden; the measurements still run. |
| Submission | **End session** sends the session record (turns, events, task items, movements, expression timeline) and the recording's id. The server takes the recording from its own store, never from what the page claims. |
| The record the AI reads | `analysis.js` turns the session into totals plus one timeline in session time. Moments under a second are left out, so it isn't cluttered. |
| The analysis | Gemini 3.8 Flash on Google Cloud (Vertex AI) returns JSON in a fixed shape: six scores with reasons and moments, strengths, things to work on, a draft note and caveats. The suggested grade is computed by our code, not by the model. One analysis runs at a time, in arrival order, and a failed one can be run again. |
| Release | The grade is a draft until **Release**. A student's grades page shows only released scores and feedback. |
| Storage | `classroom/` (gitignored), one JSON file per submission, written safely (temporary file, then rename). Hosted, it lives in the same Cloud Storage bucket as the recordings. |
| Tests | Unit tests for the class store, the record and the rubric; a browser test of the whole loop with a mock AI; one real Gemini test. |

## Likely questions

- **"How accurate is the AI's grade?"** It's a draft. The instructor decides every grade. The real test caught every mistake I planted, but it hasn't been compared with SLP faculty grading yet; that's the next step.
- **"Why not let it watch the video?"** Four times the cost, and student video would go to Google. The written record already includes the nonverbal behaviour. It can be switched on if the team wants it.
- **"Can a student see someone else's grade?"** No. Each link is tied to one student, the server checks it on every request, and only released grades are ever returned.
- **"What if a student shares their link?"** **New link** on the Students tab ends the old one at once.
- **"Where's the rubric from?"** Supported Conversation for Adults with Aphasia (Kagan, 1998), plus the task skills. The weights are mine and easy to change.
- **"What does it cost?"** About 1.5 cents per 10-minute session for the AI analysis. The live patient itself (Gemini Live, or Vidu at about $18 an hour) costs far more than the grading.
