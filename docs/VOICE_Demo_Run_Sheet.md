# VOICE Live Lab: demo run sheet (Vidu S2 + Gemini 3.8 Live)

## 1. Before recording (5 minutes)

1. **Restart the lab server so it runs the latest code.** In Terminal:
   ```bash
   lsof -ti tcp:8787 | xargs kill
   ```
   ```bash
   cd ~/Documents/clearcue-cs7980/.claude/worktrees/new-session-514f8a/voice-gemini-live-lab && npm start
   ```
   Then open or reload `http://localhost:8787` in Chrome. The top right should say **Google Cloud ready**.
2. **Patient tab:** Maria.
3. **Avatar tab:**
   - Avatar mode: **Vidu S2**.
   - Image: Maria at the table, with the objects listed under it. If the objects are missing, wait a few seconds for "Finding the objects on the table…".
   - When she picks something up: **"She reaches for the real object herself… (recommended)"**.
   - **Tremor** ticked, size 1×.
   - **Tired voice** at 1.5× (the default): slower, lower, softer. In a blind test it was rated more tired than Gemini's own voice in 5 of 6 replies. Use 1× for a subtler, more natural voice, or "off" to compare.
   - Screen shape: **Widescreen**.
4. **Sound:**
   - Use the **MacBook's own microphone**, not AirPods: the AirPods mic switches them to headset mode.
   - Play Maria through the **Mac speakers**, so the screen recording picks up her voice as well as yours. The app mutes the mic while she talks, so there's no echo.
5. **Screen recording:** press Cmd+Shift+5, choose Options → Microphone: **MacBook Microphone**, then record the Chrome window.
6. **Vidu credits:** 3,210 left, at 1 credit per second, so a 5-minute demo uses about 300.

## 2. The recording (about 5 minutes)

1. **Intro (20 s).** "This is the VOICE Live Lab. Gemini 3.8 Live plays Maria, a patient with severe non-fluent aphasia and apraxia of speech, and Vidu S2 animates her from one photo, lip-synced to Gemini's voice."
2. **Start the session.** Say: "Hi Maria, how are you feeling today?" Wait: her pauses are deliberate.
3. **Task A, object naming (the shared script).**
   1. In the Task tab, choose **A · Object naming**, then **Begin task**. The shirt 👕 card appears.
   2. Ask: "What is this item of clothing called?" Give your own support first: "Take your time. You put it on when you get dressed."
   3. If she's still stuck, click **Hint**: each click shows the next cue (meaning → first sound → model). Say it to her.
   4. Click the outcome, e.g. **Correct after cue**.
4. **Task C, sentence completion (the shared script).**
   1. Click **Complete task**, choose **C · Sentence completion**, then **Begin task**.
   2. Read: "When it rains, you use an…" Use **Hint** the same way, then record the outcome.
5. **Objects on the table (new this week).**
   1. Say: "Maria, could you pick up the pen for me?"
   2. About 4–6 seconds later she reaches **across her body** with her left hand (her right side is weak), picks the pen off the clipboard between her thumb and fingers, and lifts it a little with a trembling hand.
   3. She holds it for a moment, then **sets it back on its own spot by herself**. Each pick-up is one complete movement, so there's no need to ask her to put it down; if you do, she just answers.
   4. The pen, the clipboard, the cup and the sanitizer each have their own grip. For the napkins, ask: "Could you take a tissue?"
   5. Ask for one object at a time, and wait until she's back at rest before the next.
6. **End the session.** Optionally show the **Evidence** tab: the transcript, the task outcomes and the cues used.

## 3. If something goes wrong

| What you see | What to do |
|---|---|
| "The character session ended" | Click Start session again |
| The tremor looks odd | Untick "Draw a tremor on her hand…" in the Avatar tab |
| An extra object appears | That's Vidu's rendering; carry on, it usually fades within a few seconds |
| Her voice sounds very deep or slow | AirPods switched to headset mode: use the Mac microphone and press Start session again |
| She answers fluently | The Custom patient profile is selected: choose Maria |
| No sound in the recording | Choose the Mac microphone in the Cmd+Shift+5 options and play her through the speakers |
