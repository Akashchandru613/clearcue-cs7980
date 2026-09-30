# VOICE meeting, 30 November: vovipa (about 7 minutes)

## 1. What it is (30 s)

> vovipa is a web platform where SLP students practise with a virtual patient who has aphasia. The patients are Maria and Ben, the same two as in VOICE. They talk in real time through Gemini Live, so the student just speaks to them. The patient can be a 3D character, a 2D avatar, or a photo-real video avatar (Vidu or HeyGen). It runs in the browser, and VOICE can embed it as a page.

**Show:** the app at localhost:8787. Choose **3D** in the Avatar tab (free), then press **Start session**.

## 2. The therapy tasks (1 min)

> The student runs the same tasks as in VOICE. In object naming, a picture card appears and Maria tries to name it. In sentence completion, the student says the start of a sentence and Maria finishes it. The student logs each cue they give (semantic, phonemic, gestural and so on) and the outcome of each item, and all of that goes into the session evidence.
>
> Today I re-tested both tasks with real Gemini sessions. Maria answered "sh… sh… shirt" for the picture card and "um… brella" for the sentence. 13 of the 14 end-to-end scenarios passed. The one that didn't is a limit of the test itself: it can't match Ben's deliberately distorted speech word for word.

**Show:** Task tab → Object naming → Begin task. Ask "What is this?", log a cue, then record an outcome.

## 3. Capturing the student (2 min)

> Professor Yoon asked us to capture the student, not just the patient. Here is what the app records about the student:
>
> - **Recording:** the student's camera plus both voices, saved every 2 seconds so nothing is lost if the tab crashes.
> - **Live feedback:** a gentle prompt if they speak too fast, and a positive prompt when they smile.
> - **Facial-expression estimate:** seven expressions, shown as a timeline. I'm careful about what it means: it estimates what the face shows, not what the student feels. On faces it has never seen it gets 49% right overall, against 75% for people watching the same silent videos. It's strong on happy (91%), weak on sad and afraid.

**Show:** the "Expression" label on the stage during the session.

## 4. New today: the student's movements (2 min)

> Professor Ilmi asked whether we can capture and analyse the student's movements in real time. That's the new feature. It runs entirely in the browser, and nothing about the student is sent anywhere. It tracks:
>
> - where the student looks: facing the patient, looking away, looking down at notes, or out of view;
> - nods and head shakes;
> - leaning in or sitting back;
> - hand gestures, pointing, and touching the face.
>
> Everything is measured against the student's own usual position, so it works wherever the camera sits. During a naming task, if the student gestures while the picture is up, the app suggests logging a gestural cue.
>
> I tested it two ways. First, a 3D person performs a scripted 80-second sequence under eight conditions (different characters, resolutions, frame rates, camera noise and camera heights). It passes 247 of 248 checks. Second, real webcam takes of me following on-screen instructions. The first take passes 27 of 28 after tuning. A new dim-light take, which I hadn't tuned on, gets 21 of 28. Looking away, leaning and hands work on real video. Nods are sometimes counted twice or while gesturing, and that's what I'm fixing next.

**Show:**
1. On camera: look away, lean in, nod, wave, then rest your chin on your hand. Watch the live label change.
2. **End session → Evidence tab:** the "Student's movements" table and timeline, and the strip under the recording.

## 5. Vidu patient and the objects on the table (45 s)

> In the photo-real Vidu mode, Maria can pick up objects on her table with a trembling hand. I tested every object on paid Vidu sessions for about $1.23. The cup, pen and clipboard work reliably. Objects at the edge of the picture sometimes get duplicated, because Vidu's AI paints every frame and doesn't keep track of objects. Today I added a reset after each action, which stopped one stuck action from spoiling the next. Guaranteeing that every object behaves would need the page to draw the objects itself.

## 6. Ready for VOICE (45 s)

> - **Embedding:** VOICE can embed the app with one link. It sends VOICE messages for the session, the recording, the expressions and now the movements.
> - **Hosting:** a script deploys it to Google Cloud Run.
> - **Security review:** today I reviewed the code and fixed eight issues. The most important: one malformed web address could crash the server. Students could also see each other's recordings; now each recording has a private link, and only staff can list them all. And long sessions could run the cloud server out of memory.
> - **Tests:** 123 unit tests plus end-to-end tests, all passing.

## 7. Next steps, and questions for the team (30 s)

> Next, I'll fix the nod counting using the dim-light take. Then I'd add wait-time coaching ("give her a few more seconds") and automatic cue detection.
>
> Three questions for you:
> 1. Which student skills should the feedback score, and which should only be tips?
> 2. Mingkai, can you share the AWS endpoint format for recordings and a VOICE test page URL?
> 3. Should movement capture be shown live to students, or only in the evidence for instructors?
