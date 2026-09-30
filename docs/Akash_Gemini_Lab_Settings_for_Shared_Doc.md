# Akash Gemini Lab: Gemini Live setup used in the 16 Nov demo

Patient: Maria (severe non-fluent aphasia with apraxia of speech). Avatar: Vidu S2. The same Gemini settings work with any avatar; only the table-objects part is specific to Vidu.

## Model and connection

| Setting | Value |
|---|---|
| Model | `gemini-3.8-live` on Google Cloud (Vertex AI / Agent Platform), region `us-central1`. It isn't served on `global`. |
| Response modality | AUDIO |
| Audio format | microphone in: 16 kHz 16-bit mono PCM; Gemini out: 24 kHz 16-bit mono PCM |
| Transcription | input and output audio transcription on |
| Long sessions | context window compression (sliding window) and session resumption on |
| Function calls | `set_patient_state(emotionCode 0–9, motionCode 0–9)`, the same codes as VOICE. It must be declared `behavior: BLOCKING`: with NON_BLOCKING and a silent response, the model never speaks. For Vidu only, also `handle_object(action, object)` for the objects on the table. |

## Voice

| Setting | Value |
|---|---|
| Prebuilt voice | **Sulafat** (Gemini's "warm" female voice; median pitch about 185–218 Hz) |
| Voices to avoid for a female patient | Gacrux: measured 128 Hz median, which is in the male range |
| How the voice sounds | Gemini Live has no settings for pace, pitch or emotion. The prebuilt voice only sets the timbre. Delivery is steered by a "HOW YOU SOUND" section in the prompt (full text below). |
| Temperature | **default (no override).** Keep any override between 1.0 and 1.5. Below 1.0 the voice breaks into a steady "aaah" tone or silence, while the transcript still looks fine (Ben, 15 replies at each setting: 0.15 → 15 broken, 0.5 → 13, 0.7 → 1, 1.0 / 1.5 / default → 0). At 2.0 the words get garbled. |

**How the reference voices were used.** No voice cloning or recorded patient audio is involved. Gemini Live only offers its own prebuilt voices, so those were the reference voices.
1. **Pick by pitch:** I compared candidate prebuilt voices by measuring the median pitch of Gemini's raw audio. Sulafat (about 185–218 Hz) suits a woman in her late sixties. Gacrux (128 Hz) sounded male, so it was dropped.
2. **Shape it with the prompt:** the chosen voice sets only the timbre. The "HOW YOU SOUND" text in the prompt makes it quiet, tired, sad, slow, shaky and slightly accented.
3. **Check the result:** I recorded sessions with six clinician questions for each variant and scored the replies two ways. Measured: words per minute, pause lengths and pitch. Listened: an audio-only "SLP listener" (gemini-3.8-flash) rated realism, struggle, sadness and naturalness. Each variant was judged 2–3 times, because the listener varies by about ±1 point on the same audio.
4. **One limit:** Gemini's voice can't really produce apraxic distortion; the listener always found it "too crisp". Spelling the distorted attempts in the prompt and asking for an irregular rhythm helped the most.

## Speech rate

Gemini Live has no speech-rate parameter. The rate comes from the prompt, in three places:
- the profile line "speech rate is very slow and effortful, one to three words at a time with pauses between them";
- the behaviour rules: every reply is one to four words at most, the rhythm is irregular, and she is "stuck in a long silent block" between words;
- the voice direction: "Speech is effortful and slow… Each reply lasts at most about eight seconds."

Typical replies in today's sessions were 2–7 seconds of audio for 15–40 characters of text.

## Pauses

- **Gemini keeps every "…" short.** Each word-finding pause comes out under about 0.9 s, however long the prompt asks it to be.
- **So the relay lengthens pauses before the audio reaches the avatar** (`speech-pacing.js`, used in the HeyGen and Vidu modes):
  - a quiet gap is a stretch below −42 dB lasting at least 0.15 s;
  - each gap is stretched by a random factor between **1.6× and 2.6×**, up to **2.2 s** at most;
  - the added time is filled with faint noise at the gap's own quietest level (looping the quiet frames sounded like panting);
  - the silence at the end of a reply isn't stretched.
- **Struggle hisses** ("th… three") are kept, but each one is capped at **1.2 s**. Gemini sometimes made them 5 s long.
- **Gemini's broken steady tone** is cut after **2.5 s**, and the patient is asked to say it again. A tone and a hiss are told apart by zero-crossing rate: the tone has fewer than 2,500 a second, a hiss has more.

## Turn-taking

| Setting | Value |
|---|---|
| Automatic activity detection | prefix padding **220 ms**, silence before end of turn **550 ms**, start and end sensitivity left at the default |
| Interruptions | `START_OF_ACTIVITY_INTERRUPTS` (the student can interrupt her) |
| Echo | the mic is closed while the patient talks, otherwise laptop speakers make Gemini interrupt itself |

## Patient prompt

- **What was used:** Maria's profile (v3), sent as the system instruction. That's 9,400 characters, full text below. In Vidu mode a table section is added (the objects on her table and where each one is), which brought today's prompt to 12,901 characters.
- **The rules that mattered most:**
  1. Every reply is one to four words.
  2. Spell the distorted attempts in the prompt ("suh… stoke… st-roke"), never clean stutters.
  3. Irregular rhythm.
  4. At most one sigh per conversation, because acted sighs sound theatrical.
  5. Never step out of the role. No disclaimers or medical advice: Gemini sometimes added "This information is not medical advice…" in the patient's voice. The rule took that from 2 in 21 health questions to 0 in 21.
- **Tip for Evelyn on Unity:** a profile written as description ("short phrases, fairly fluent, no grammar errors") made Gemini speak almost normally. Explicit non-fluent rules plus a couple of example exchanges fixed it: the longest unpaused run went from 8 words to 1–2.

## Notes for the Unity side

- Unity can use the same relay: `ws://127.0.0.1:8787/live?backend=vertex`. It keeps the Google key on the server and applies the same setup.
- **AirPods:** when Unity opens the AirPods microphone, they drop to headset mode (24 kHz output). The team's `UnityFilterSink` reads `AudioSettings.outputSampleRate` only once, so the voice then plays too low and slow ("monster voice"). Use the Mac's own microphone as the input.
- When a voice sounds wrong, measure the pitch of Gemini's raw audio first, before changing the voice or the prompt.

## Full patient prompt (Maria, 9,400 characters)

[Paste the contents of `docs/Maria_Character_Prompt.txt`.]
