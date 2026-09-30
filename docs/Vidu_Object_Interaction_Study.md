# Vidu S2 object interaction: why pick-ups failed, and what fixed them

Bench study in the VOICE Live Lab (`voice-gemini-live-lab/scripts/vidu-bench/`), 19–23 Nov 2026.

## Problem

In Vidu mode, when the student asked Maria to pick up an object:
- she did not pick it up properly;
- objects appeared to pass into one another;
- her movement was quick and steady, not the slow, shaky movement of a patient after a stroke.

## Method

**Scripted sessions.** Each Vidu S2 session was scripted, with Vidu's own session recording on. There was no Gemini and no microphone, so only the rendering varied. Each session ran three cycles of "pick up the paper cup → hold → put it down", while a short spoken phrase drove the lips as a real reply would. All sessions used the same patient picture and object list.

**Scoring.** Every cycle was scored in three ways:
1. **Measured from the video:**
   - the cup tracked by template matching;
   - a second-cup (duplicate) detector, matching at several sizes;
   - change in every other object's area;
   - hand tremor from optical-flow tracking of the held cup, as 3–12 Hz band power measured against a static object as the noise floor.
2. **Gemini 3.8 Flash as judge:** frames every 0.5 s, scored on a fixed rubric (reach, grasp, lift, hand used, pop-in, duplicate, overlap, put-back, speed, tremor, realism), twice per cycle.
3. **Visual review** of contact sheets for every cycle.

**Cost:** 246 Vidu credits, about $1.23.

## Conditions and results

| | A: object picture (old default) | B: motion text + object picture | **C: motion text only** | D: Vidu action library |
|---|---|---|---|---|
| Real cup picked up | 0/3 | 3/3, never released | **3/3** | 0/3 |
| Correct (left) hand | partly | 3/3 | **3/3** | 0/3 (right hand) |
| Phantom or duplicate cup | 3/3 (oversized, in front of the clipboard) | ~0/3 | 1/3, brief | 3/3 |
| Put back down | no | no (judge 0/6) | **yes (judge 6/6)**, sometimes off its spot | phantom set on the clipboard |
| Judge realism (1–7) | 3.0 | 3.7 | **3.7** | 3.2 |
| Visible tremor | none | none | none (0.5% of cup height) | none |

## What we learned

- **The object picture is the cause of the phantoms.** Vidu's object picture (`prompt_operation`) is a reference-image edit that changes the picture's appearance. It does not animate a grasp, so it draws a new, oversized cup instead of picking up the real one. Combined with a motion text, the "holding" state sticks and she never lets go.
- **Library actions aren't tied to the photo.** Vidu's action-library entries are generic "composite poses": they bring in a new cup in the wrong hand. Vidu's rewrite of the description also added "a neutral, relaxed expression".
- **Plain motion text works best.** A plain description of the patient's own movement of the object in the picture produced real left-hand pick-ups in all 3 cycles. It said where the object stands and that the rest of the table stays put.
- **Text adjectives do nothing for speed or tremor.** "Slowly" and "trembling" changed neither. The held cup moved only 0.7–0.8 px RMS, about 0.5% of its height.
- **The reset only resets her pose.** `baseline_reset` (type 15) is applied within 0.5 s, but it does not remove an object Vidu has already drawn.

## What changed in the app

- **Object handling.** The default (`objectMode: 'motion'`, in `vidu.js` `objectMotion`) is her own slow movement of the real object:
  - left hand, elbow on the table, a small lift;
  - put back on its own spot between its neighbours;
  - one action at a time, and picking up something new first puts down what she holds;
  - the 0–9 code texts wait while a hand action plays.
- **Old setting migrated.** Saved settings move off the old object-picture mode, with a notice. That mode is still available, labelled "not recommended".
- **Motion style** is sent once at the start of the session (type 97): motor only, because "recovering from a stroke" made her face cry throughout.
- **Hand tremor** (`public/js/hand-tremor.js`):
  - MediaPipe finds her left hand in Vidu's video, and a WebGL layer shakes the hand and what it holds at 4.6–5.8 Hz;
  - it runs from the reach until the object is put back (from the `handle_object` calls) and while the hand moves, not while it rests;
  - measured on the bench recording: the held cup shakes 1.7–2.3 px RMS (about 1.3% of its height), peaking at 5.2–5.6 Hz with 91–92% of the motion in the tremor band;
  - the static noise floor stays at 0.04 px;
  - there's a setting to turn it on or off and a size slider.
- **Tests:** 70 of 70 unit tests pass, including new ones for the motion mode, the action queue, the motion style and the tremor waveform. The waveform test caught a phase bug that would have turned the shake into noise after a few minutes; it's fixed.

Clip: `docs/Vidu_Pickup_Before_After.mp4` shows the old setting (A) beside the new one (C, with the drawn tremor), timed from the pick-up command.

## Round 3: every object, not only the cup (23 Nov)

In a live test, the cup and the clipboard were handled logically, but the pen appeared in her hand from nowhere. Every object had been getting the cup's template, with nothing about the pen being thin, lying on the clipboard, and sitting on her weak side.

Each object's motion text now covers:
- **how it's held:** pinch a pen, wrap the hand round a cup or bottle, grip a clipboard by its edge, lift a stethoscope by its tubing;
- **which side of her it's on:** her good left hand reaches across her body for things on her right;
- **what it rests on:** "lifts it off the clipboard; the clipboard stays where it is, now without it";
- **taking one item:** a new `take_one` action, a tissue from the box or a pen from the pen holder.

Scripted session (78 credits), one action each:

| Object | Result |
|---|---|
| Pen (on the clipboard, her right) | ✅ reaches across her body, pinches the pen, lifts it off the clipboard, which is left empty, and puts it back. No pen appearing from nowhere. |
| Clipboard (her right) | ✅ grips the edge, lifts it, holds it up as if reading, and its spot stays empty |
| Hand sanitizer (her left) | ✅ wraps her hand round the bottle and lifts it. ⚠️ Vidu ended the movement by setting it down near the cup, and redrew the original at home (two bottles). |
| Tissue from the box (her far right) | ❌ she never reached the box: a tissue appeared in her hand on the other side, then turned into a thin dangling shape |

Changes made from this:
- **Pick-ups put themselves back.** Every pick-up now ends "sets it back down on exactly the same spot it came from", and a put-down sends no movement of its own. Vidu sets the object down by itself, and a new spot made it draw a second copy.
- **Far-side objects come closer first.** For things at the far end of her weak side (the tissue box), she first drags them toward herself, a large movement Vidu can show, before taking one out.

Neither change has been checked on Vidu yet.

## Not yet confirmed

- **The new defaults in a live session:** the full app path with Gemini deciding the pick-up. This needs a paid session.
- **Slower reaching:** the "three slow steps" option is implemented but untested on Vidu.
- **Put-back position:** text can't pin it exactly, so the cup sometimes lands off its spot.
- **Duplicate cups:** Vidu sometimes redraws the cup at its original place when it's set down nearby (1 of 3 cycles in C).

## Round 4: every object, and a reset after each action (30 Nov)

Two scripted sessions, the app's own texts (`vidu-bench/run.mjs --condition F`), 168 + 78 credits.

**Text changes tried first:**
- the object is lifted straight up and kept right above its own spot, then lowered straight back onto it;
- no more dragging far objects closer (a moved object is what made Vidu redraw the original);
- a tissue is the one sticking up out of the box, with the next one showing in its place;
- something lying under another thing (the brochure under the folder) slides out and back under, instead of going straight up through it.

**Session 1, nine objects, one after another:**

| Object | Result |
|---|---|
| Paper cup | ✅ real cup, one cup; ⚠️ lifted to head height, set down a little off its spot, in front of the stethoscope |
| Pen | ✅ real pen, back on the clipboard |
| Hand sanitizer | ❌ a second bottle stayed on the table while she held one (2 of 2 rounds now) |
| Tissue | ✅ leaned across and pulled out the tissue; ❌ then froze holding it up for ~30 s |
| Clipboard | ❌ not done: still frozen with the tissue |
| Stethoscope | ❌ the tissue in her hand turned into a stethoscope; the real one stayed on the table |
| Pen holder | ❌ the stethoscope turned into a pen; she never reached the holder |
| Folder, brochure | ❌ a new folder and a new brochure appeared at the clipboard's place; the real ones never moved; a second sanitizer bottle appeared too |

**What changed in the app:** after each hand action, once its movement and put-back are over (13 s after the text), she goes back to the starting picture's pose (`baseline_reset`, type 15), and the next action and the 0–9 codes wait for it (`vidu.js` `RESET_AFTER_MS`). The reset waits for the end of a reply, as it closes her mouth.

**Session 2, with the reset (tissue, cup, pen, clipboard):**

| Object | Result |
|---|---|
| Tissue | ❌ a second tissue box appeared under her good hand, where the cup stands |
| Paper cup | ✅ real cup, one cup, back on its spot; ⚠️ still lifted to head height |
| Pen | ✅ real pen, back on the clipboard |
| Clipboard | ✅ real clipboard, its spot empty while held, put back |
| Reset | ✅ back at rest after every action: no more freezing, and nothing turned into the next object |

## Conclusions

- **Reliable on Vidu:** the paper cup, the pen and the clipboard. These are the objects near the middle of the picture, on the table's front half.
- **Not reliable:**
  - the tissue box, at the far end of her weak side: either she reaches it and freezes, or Vidu invents a second box;
  - the objects at the picture's right-hand edge (hand sanitizer, pen holder, folder, brochure): Vidu doubles or invents them, and the sanitizer even doubled while nobody touched it.
- **Words don't set how high she lifts.** "Only a few centimetres" still gave head height.
- **The reset only fixes her pose.** It stops one stuck action from spoiling the next, but it doesn't remove an object Vidu has already invented.
- **A real guarantee needs objects drawn by our own code.** With Vidu drawing them, a demo is safest with only the reliable objects ticked in the Avatar tab's "On the table" list, or with a new table picture: fewer objects, all near the middle and away from the picture's edges.
