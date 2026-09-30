# Prof. Tehmina Amjad's feedback on the VoViPa manuscript draft, and what changed

Revised paper: `main.tex` / `main.pdf` (13 pages, the last page a third of a column of references). Overleaf upload: `vovipa-manuscript-overleaf-v2.zip` (main.tex + figures/). The draft she commented on is kept as `main_v1_before_feedback.tex`.

## 1. Spell out abbreviations at first use
> "With first use of an abbreviation, use its full form, like you did for SLP in the first sentence. Once abbreviated, you can use abbreviation."

Done. Expanded once in the abstract and again at first use in the body:
- V.O.I.C.E. (Virtual Observation and Interactive Clinical Education)
- research questions (RQs)
- application programming interface (API)
- Ryerson Audio-Visual Database of Emotional Speech and Song (RAVDESS)
- root mean square (RMS)
- WebGL (Web Graphics Library)
- the GRID audio-visual corpus

FACS and SLP were already spelled out. The "2 px RMS" in Table I came before the expansion, so it now reads "about 2 pixels of movement".

## 2. Add a figure with screenshots of the system
> "Consider including another figure in paper that shows screenshots of the developed system..."

Done, as two figures, each showing a page that a student or an instructor actually sees:
- Fig. 2(a): the student's practice page (the student's personal link) in a live session with Gemini 3.8 Live and Vidu S2: the photoreal Maria with the current item drawn on the picture card on her table, the recording indicator, the live pace prompt ("Try speaking a little more slowly."), and the task panel for recording each item's outcome. The student was simulated (a computer voice into the microphone, a drawn stand-in for the camera); the session took 24 Vidu credits.
- Fig. 2(b): four frames from a Vidu S2 session in which Maria picks up the paper cup, holds it and puts it back (0, 1.7, 2.9 and 6.1 s from the first frame).
- Fig. 3 (one column, next to the paragraph that describes it): part of the instructor's grading page after a session: "Measured during the session" (facing the patient, nods, gestures and pointing, speaking pace, talking over the patient, facial expression estimate) and the task items the student logged. From the offline end-to-end test (stand-in for the live model, camera fed a recorded face video), as the caption says.

Earlier versions used the 3D Maria from the offline test for (a) and the developer lab page (titled "VOICE Live Lab", which students never see) for the feedback panel; both were replaced so the figures show what students and instructors see, with the photoreal patient the title promises.

Because Fig. 3 shows the grading page, the paper now describes it in a short paragraph at the end of Section III-D ("What the student and the instructor see"), including the Gemini draft feedback (not evaluated, stated as such). Related sentences were corrected to match the app: Fig. 1's caption now says "all live analysis" runs in the browser, the Discussion no longer says the expression estimate is kept "out of any grade" (it is part of the record the drafting model reads, with an instruction never to rest a judgment on one expression), and the privacy paragraph says what is saved, sent and read.

## 3. End Section II with how the work differs from existing approaches
> "At the end of this section, add a small paragraph to conclude this section by highlighting how the proposed work differs from existing approaches."

Done. New Section II-E, "How VoViPa differs from existing approaches", compares four groups:
- standardized patients
- text-based virtual patients, including V.O.I.C.E.
- streaming avatars
- learner-measurement methods

Each of these solves one part. VoViPa combines them in one browser session and measures where each part fails on the audio and video.

## 4. Why these pacer values?
> "Is there any reason behind these values specifically? Like something from literature? Or experimental observation to choose these?"

Done, with an experiment against the literature. The draft's numbers were the pacer's general defaults; the patients use a factor of 1.6 to 2.6 and at most 2.2 s, and the text now says so.

- **New offline test** (`scripts/voice-bench/pauses.mjs`). Six saved replies of Maria were passed through the real pacer 200 times each, and every silent pause of at least 0.15 s was measured.
  - Unpaced, the mean pause is 0.65 s, shorter than healthy speakers.
  - With the patients' setting the mean is 1.33 s. Angelopoulou et al. 2024 report 1.29 s for people with aphasia and 0.93 s for healthy speakers (picture description, Table 2).
  - The general default (×1.8 to 3.2) gives 1.58 s, too long, and a milder ×1.2 to 1.8 gives 0.98 s, close to healthy speech.
- **Caveat, stated in the paper:** the study counted pauses with no minimum length. If every silence of 40 ms or more is counted (which also takes in stop closures inside words), the means are 0.44 s unpaced and 0.86 s paced. So the match holds for pauses as the pacer defines them (0.15 s or more).
- **Still future work:** the pacer matches the average only. How the pauses should be spread, and how they sound to clinicians, needs clinicians' ratings.

## 5. Justify every threshold and window
> "If you mention any threshold, any window range or something like, try to provide a reference or experimental justification for selecting this threshold."

Done. **Table I** lists each main threshold with its value and its basis, and the text gives the same reasons. Most values now have a test behind them, not just a reason.

- **Pace prompt** (`scripts/speech-rate-bench.mjs --sweep`).
  - The 4.6 syllables/s threshold: the trade-off between 4.2, 4.6 and 5.0 on seven voices, plus normal conversational pace [Yuan 2006] and slower speech helping comprehension in aphasia [Pashek 1982].
  - Window: 4 to 8 s behave almost the same; 3 s prompts a slow voice.
  - Hold: without the 0.5 s hold a slow voice is prompted; 1 s only delays the prompt.
  - Gap: on real speakers (GRID read one after another) no gap gives 32 prompts a minute, 10 s gives 3.4 and 20 s gives 2. Reduced feedback frequency helps learning in motor-learning studies [Salmoni 1984; Winstein and Schmidt 1990]; the 20 s itself is stated as our choice.
  - New honest detail: the meter reads GRID at 4.45 syllables/s, against 4.25 by voiced time (the definition used for the synthetic voices) and 3.2 by the corpus's word timings.
- **Facial expression** (`scripts/emotion-bench.mjs sweep`, 24 actors held out in turn).
  - Preference for neutral: none gives 63% accuracy but reads 31% of neutral clips as tense; +0.25 gives 66% and 9%; the app's +0.5 gives 60% and 2%. The paper says openly that we trade 6 points of accuracy for far fewer wrong labels.
  - Resting face: 10th to 50th percentile, 30 to 180 s windows and 1 to 5 s learning all fall within 2 points, with the 30th percentile highest. Learning it in the session (60%) beats a resting face taken from neutral clips (57%).
  - Smoothing: 0.25 to 0.5 s score the same; 1 s loses 3 points.
  - Hold: with 0.8 s the label changes 15 times a minute, against 14 true changes; with no hold it changes 34 times a minute. Spontaneous expressions last 0.5 to 4 s [Matsumoto and Hwang 2019].
- **Movement** (`scripts/movement-bench.mjs sweep`, one value at a time on all saved runs).
  - Only a 0.8 to 1.0 s hold for looking away, 20 to 25° turns, a 5° nod, 8 to 12% closer and about 13% farther pass every check.
  - The look-down and look-up angles, the shake size, the usual-position window (20 to 240 s) and its learning time change no result. The paper says the tests do not constrain them.
  - Head orientation [Stiefelhagen and Zhu 2002] and eye-only gaze shifts [Stahl 1999] are cited for looking away.
- **Drawn tremor.**
  - Frequency: 4.6 to 5.8 Hz, inside the 4 to 8 Hz band of pathological tremor [Bhatia 2018].
  - Size: re-measured offline at the current setting (`scripts/vidu-bench/render-tremor.mjs`, then `tremor.py`). The cup shakes 2.4 to 3.3 px RMS, 1.9% of its height, 95% of it between 3 and 12 Hz.
  - That is about 0.5 cm for a standard 9 to 11 cm paper cup, which is TETRAS grade 1.5 of 4, "visible but under 1 cm" [Elble 2012].
  - The draft said the first setting was 2% of hand height; the code says 3% each way, now corrected.
- **Still by ear or design, and said so:** the softening of the tired voice (chosen by blind ratings of the original voice and two strengths) and the 20 s gap itself.
- **Unchanged from the first revision:**
  - temperature 1.0 to 1.5 (our sweep, Fig. 4, and [Holtzman 2020]);
  - voice band 300 to 2500 Hz [Peterson and Barney 1952];
  - steady-tone cut and hiss limit (measured on replies; no speech cut in 300 GRID sentences);
  - return to pose after 13 s (Vidu bench: put-backs end 9-14 s after the motion text, so the slowest is cut short by up to 1 s; the paper says so).

All new references were checked against the published sources (Angelopoulou 2018 and 2024, Salmoni 1984, Winstein and Schmidt 1990, Elble 2012 TETRAS). Earlier, four unverifiable sources were replaced: Deuschl, Ekman 2003, Hadar and Murphy-Chutorian.

## 6. Confusion matrix and precision / recall / F1
> "Consider including a confusion matrix and additional classification metrics, such as precision, recall, and F1-score if possible."

Done. I added precision and F1 to `scripts/emotion-bench.mjs` and reran the full leave-one-actor-out test (24 actors, 1,440 clips). It reproduced the draft's numbers exactly: 60% accuracy, 58% balanced. New Table IV now combines:
- the 7×7 confusion matrix, as % of each row, shaded;
- precision, recall and F1 for each expression;
- macro averages: precision 71%, recall 58%, F1 0.58.

The text explains what the matrix shows:
- 60% of sad clips and 49% of surprised clips were labeled neutral.
- So neutral has the lowest precision (40%), while the other six expressions are at 64 to 88%.
- When the model names an expression other than neutral, it is usually right.

The abstract now reports the macro-averaged F1 score too.

## Other fixes made along the way
- **Paper checked against the code.** Corrections:
  - A hiss is never cut, only shortened to 1.2 s.
  - The face tracker runs at about 15 frames per second while movement tracking is on.
  - The drawn tremor is now about 4.5% of hand height.
  - The gesture definition now matches the code.
- **Resting face (Table I).** The full 24-actor bench reversed the old 4-actor result. Learning the resting face in the session scored 60%, against 57% with a resting face taken from neutral clips. Table I now uses the 24-actor numbers.
- **Movement and take results.** Re-scored with the current code (248/248, 28/28, 25/28); they match the text.
- **Acknowledgment.** Now thanks Prof. Amjad for her comments; remove this if you prefer.
- **American spelling throughout.**
