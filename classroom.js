// The class: students (a roster, each with a personal sign-in link), assignments (the setup students practise
// with: patient, avatar, task, tips) and submissions (each finished student session: its record, the AI's
// analysis, the instructor's grade). Students never see a result until the instructor releases it: then only the
// final score and the instructor's feedback. Stored as JSON files in `dir` (CLASSROOM_DIR, default classroom/,
// gitignored: student records and grades).
//
// Instructor (isInstructor: the staff key on a hosted copy, the person at this computer otherwise):
//   GET  /api/class/students                      → { students } (each with its personal link token)
//   POST /api/class/students            { name, email }
//   POST /api/class/students/<id>/link            → a new link; the old one stops working
//   POST /api/class/students/<id>/remove          (their submissions stay)
//   GET  /api/class/assignments
//   POST /api/class/assignments         { title, instructions, setup }
//   POST /api/class/assignments/<id>    { archived }
//   GET  /api/class/submissions                   → one line per submission, newest first
//   GET  /api/class/submissions/<id>              → the whole submission
//   POST /api/class/submissions/<id>/review { action: 'save' | 'release' | 'withdraw', feedback, score }
//   POST /api/class/submissions/<id>/analyze      → run the AI analysis again
// Student (their link's token: x-student-token, or ?s= where a header cannot be sent):
//   GET  /api/me                                  → { student: { name }, assignments }
//   POST /api/me/submissions            { assignmentId, evidence, recording: { ids }, video: 'coming' | 'none', videoOffsetS }
//   POST /api/me/submissions/<id>/video           the session's small video copy for the AI (raw body)
//   GET  /api/me/grades                           → their submissions; score and feedback only once released
import { mkdir, readFile, writeFile, rename, readdir, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { RUBRIC, OUT_OF, suggestedScore, validScore } from './public/js/rubric.js';

const ID_RE = /^[0-9a-f]{16}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;
const RECORDING_ID_RE = /^[0-9TZ-]+-[0-9a-f]{6}$/;
const AVATAR_MODES = ['3d', 'local', 'vidu', 'heygen'];
const MAX_EVIDENCE = 8 * 1024 * 1024;
const MAX_VIDEO = 60 * 1024 * 1024;
const VIDEO_EXT = (mime) => (/mp4/.test(mime) ? 'mp4' : 'webm');
const newId = () => crypto.randomBytes(8).toString('hex');
const newToken = () => crypto.randomBytes(18).toString('base64url');
const sameToken = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);

export function classroomApi(dir, { isInstructor = () => false, analyze = null, log = () => {}, recordingsDir = null, isAllowedOrigin = () => true, videoWaitMs = 10 * 60 * 1000 } = {}) {
  const subDir = path.join(dir, 'submissions');
  const rosterFile = path.join(dir, 'roster.json');
  const assignmentsFile = path.join(dir, 'assignments.json');
  const subFile = (id) => path.join(subDir, `${id}.json`);
  let ready = null;
  const ensure = () => (ready ??= Promise.all([mkdir(dir, { recursive: true }), mkdir(subDir, { recursive: true })]));

  const json = (res, status, body) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
  const readJson = async (req, limit = 256 * 1024) => {
    let n = 0;
    const parts = [];
    for await (const c of req) {
      n += c.length;
      if (n > limit) throw Object.assign(new Error('Body too large'), { status: 413 });
      parts.push(c);
    }
    try {
      return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
    } catch {
      throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
    }
  };
  const load = async (file, fallback) => {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return structuredClone(fallback);
      throw err;
    }
  };
  // written whole to a temporary file, then renamed over the old one: a crash never leaves half a file
  const save = async (file, data) => {
    const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
    await writeFile(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
    await rename(tmp, file);
  };
  // one change at a time (read, change, write) so two requests never overwrite each other's change
  let queue = Promise.resolve();
  const locked = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  // ---- roster ----------------------------------------------------------------------------------------------------
  let rosterCache = null;
  const roster = async () => {
    if (rosterCache && Date.now() - rosterCache.at < 3000) return rosterCache.data;
    await ensure();
    const data = await load(rosterFile, { students: [] });
    rosterCache = { at: Date.now(), data };
    return data;
  };
  const changeRoster = (fn) =>
    locked(async () => {
      rosterCache = null;
      const data = await roster();
      const out = await fn(data);
      await save(rosterFile, data);
      rosterCache = null;
      return out;
    });

  const tokenOf = (req, searchParams) => {
    const t = String(req.headers['x-student-token'] ?? searchParams?.get('s') ?? '');
    return TOKEN_RE.test(t) ? t : null;
  };
  /** The student whose link this request carries, or null. */
  async function studentFor(req, searchParams) {
    const token = tokenOf(req, searchParams);
    if (!token) return null;
    const { students } = await roster();
    return students.find((s) => sameToken(s.token, token)) ?? null;
  }

  // ---- assignments ---------------------------------------------------------------------------------------------
  const assignments = async () => (await ensure(), load(assignmentsFile, { assignments: [] }));
  const changeAssignments = (fn) =>
    locked(async () => {
      const data = await assignments();
      const out = await fn(data);
      await save(assignmentsFile, data);
      return out;
    });

  /** The setup an instructor sends, kept to the fields the student's page uses. */
  function cleanSetup(setup = {}) {
    const taskOk = (id) => /^[a-z0-9_-]{1,40}$/.test(String(id ?? ''));
    const taskIds = [...new Set((Array.isArray(setup.taskIds) ? setup.taskIds : [setup.taskId]).filter(taskOk))].slice(0, 10);
    if (!taskIds.length) taskIds.push('conversation');
    const profile = setup.profile && typeof setup.profile === 'object' && !Array.isArray(setup.profile) ? setup.profile : null;
    if (!profile || !/^[A-Za-z0-9_-]{1,40}$/.test(String(profile.id ?? ''))) throw Object.assign(new Error('The assignment needs a patient'), { status: 400 });
    if (JSON.stringify(profile).length > 96 * 1024) throw Object.assign(new Error('The patient profile is too large'), { status: 413 });
    const coach = setup.coach ?? {};
    return {
      profile,
      avatarMode: 'vidu', // the only avatar now (AVATAR_MODES: what older assignments may hold)
      // the session's tasks, done one after another (taskId: the first, for pages made before there could be several)
      taskIds,
      taskId: taskIds[0],
      backend: ['gemini', 'vertex'].includes(setup.backend) ? setup.backend : null,
      model: /^[a-z0-9][a-z0-9.-]{2,80}$/.test(String(setup.model ?? '')) ? setup.model : null,
      coach: { pace: coach.pace !== false, face: coach.face !== false },
    };
  }

  // ---- submissions ---------------------------------------------------------------------------------------------
  const loadSub = async (id) => (ID_RE.test(String(id)) ? load(subFile(id), null) : null);
  const changeSub = (id, fn) =>
    locked(async () => {
      const sub = await loadSub(id);
      if (!sub) return null;
      const out = await fn(sub);
      sub.updatedAt = new Date().toISOString();
      await save(subFile(id), sub);
      return out ?? sub;
    });
  async function allSubs() {
    await ensure();
    const out = [];
    for (const name of await readdir(subDir)) {
      if (!/^[0-9a-f]{16}\.json$/.test(name)) continue;
      try {
        out.push(JSON.parse(await readFile(path.join(subDir, name), 'utf8')));
      } catch {}
    }
    return out.sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
  }
  const videoFile = (sub) => (sub.video?.file ? path.join(subDir, path.basename(sub.video.file)) : null);

  /** The session's recording, as the recordings store has it (never what the page claims). */
  async function recordingFor(ids = []) {
    if (!recordingsDir || !Array.isArray(ids)) return null;
    const parts = [];
    for (const id of ids.slice(0, 12)) {
      if (!RECORDING_ID_RE.test(String(id))) continue;
      try {
        const r = JSON.parse(await readFile(path.join(recordingsDir, `${id}.json`), 'utf8'));
        parts.push({ id: r.id, file: r.file, mime: r.mime, seconds: r.seconds ?? null, bytes: r.bytes ?? null, status: r.status });
      } catch {}
    }
    return parts.length ? { parts, seconds: parts.reduce((a, p) => a + (Number(p.seconds) || 0), 0) || null } : null;
  }

  /** What the instructor's list shows of one submission. */
  function summary(sub) {
    return {
      id: sub.id,
      studentId: sub.studentId,
      studentName: sub.studentName,
      assignmentTitle: sub.assignmentTitle,
      submittedAt: sub.submittedAt,
      durationS: sub.session?.durationS ?? null,
      patient: sub.session?.patient ?? null,
      task: sub.session?.task ?? null,
      ai: { status: sub.ai?.status ?? 'waiting', suggestedScore: sub.ai?.suggestedScore ?? null, usedVideo: sub.ai?.usedVideo ?? null },
      review: { status: sub.review?.status ?? 'none', score: sub.review?.score ?? null, releasedAt: sub.review?.releasedAt ?? null },
    };
  }

  /** What a student sees of their own submission: nothing about it until the instructor releases the grade. */
  function gradeView(sub) {
    const released = sub.review?.status === 'released';
    return {
      id: sub.id,
      assignmentTitle: sub.assignmentTitle,
      submittedAt: sub.submittedAt,
      durationS: sub.session?.durationS ?? null,
      status: released ? 'graded' : 'awaiting',
      ...(released ? { score: sub.review.score, outOf: OUT_OF, feedback: sub.review.feedback ?? '', releasedAt: sub.review.releasedAt } : {}),
    };
  }

  // ---- the AI analysis: one at a time, in the order the sessions arrived ------------------------------------------
  const pending = [];
  const waiting = new Map(); // id → timer: a submission whose video copy is still on its way
  let running = false;
  function enqueue(id) {
    clearTimeout(waiting.get(id));
    waiting.delete(id);
    if (!pending.includes(id)) pending.push(id);
    pump();
  }
  async function pump() {
    if (running || !analyze) return;
    running = true;
    try {
      while (pending.length) {
        const id = pending.shift();
        const sub = await changeSub(id, (s) => {
          s.ai = { ...(s.ai ?? {}), status: 'analyzing', startedAt: new Date().toISOString(), error: null };
        });
        if (!sub) continue;
        try {
          const file = videoFile(sub);
          const result = await analyze({ submission: sub, videoPath: file && sub.video?.status === 'received' ? file : null, videoMime: sub.video?.mime ?? null });
          const criteria = normalizeCriteria(result.analysis?.criteria);
          await changeSub(id, (s) => {
            s.ai = {
              status: 'done',
              model: result.model ?? null,
              usedVideo: Boolean(result.usedVideo),
              videoNote: result.videoNote ?? null,
              input: typeof result.input === 'string' ? result.input.slice(0, 200_000) : null, // what the model read, for the instructor
              usage: result.usage ?? null, // tokens: input, output (thinking included), for the cost
              analysis: { ...result.analysis, criteria },
              suggestedScore: suggestedScore(criteria),
              at: new Date().toISOString(),
            };
          });
          log(`analysis of ${id} done (suggested ${suggestedScore(criteria) ?? '-'} / ${OUT_OF}${result.usedVideo ? ', with video' : ', without video'})`);
        } catch (err) {
          await changeSub(id, (s) => {
            s.ai = { ...(s.ai ?? {}), status: 'failed', error: String(err.message ?? err).slice(0, 500), at: new Date().toISOString() };
          });
          log(`analysis of ${id} failed: ${err.message}`);
        }
      }
    } finally {
      running = false;
    }
  }
  /** Each rubric skill once, its score a whole number 0-10 (a skill the AI left out: not observed). */
  function normalizeCriteria(list = []) {
    return RUBRIC.map((c) => {
      const x = (Array.isArray(list) ? list : []).find((v) => v?.id === c.id) ?? {};
      const score = Math.min(10, Math.max(0, Math.round(Number(x.score))));
      const observed = x.observed !== false && Number.isFinite(score);
      return {
        id: c.id,
        label: c.label,
        weight: c.weight,
        observed,
        score: observed ? score : null,
        rationale: clean(x.rationale, 2000),
        moments: (Array.isArray(x.moments) ? x.moments : []).slice(0, 8).map((m) => ({ at: clean(m?.at, 12), note: clean(m?.note, 400) })),
      };
    });
  }
  function waitForVideo(sub) {
    const left = Math.max(0, videoWaitMs - (Date.now() - Date.parse(sub.submittedAt)));
    clearTimeout(waiting.get(sub.id));
    // the page closed before its video copy arrived: analyse without it
    waiting.set(sub.id, setTimeout(() => {
      changeSub(sub.id, (s) => {
        if (s.video?.status === 'coming') s.video.status = 'missing';
      }).then(() => enqueue(sub.id));
    }, left).unref?.() ?? null);
  }

  /** After a restart: carry on with what was waiting or half done. */
  async function resume() {
    for (const sub of await allSubs()) {
      const st = sub.ai?.status;
      if (st === 'queued' || st === 'analyzing') enqueue(sub.id);
      else if (st === 'waiting') sub.video?.status === 'coming' ? waitForVideo(sub) : enqueue(sub.id);
    }
  }

  // ---- requests ----------------------------------------------------------------------------------------------------
  async function handle(req, res, pathname, searchParams) {
    if (!pathname.startsWith('/api/class/') && pathname !== '/api/me' && !pathname.startsWith('/api/me/')) return false;
    if (req.method !== 'GET' && !isAllowedOrigin(req.headers.origin, req)) return json(res, 403, { error: 'Forbidden origin' }), true;
    try {
      await ensure();
      if (pathname.startsWith('/api/class/')) {
        if (tokenOf(req, searchParams) || !isInstructor(req, searchParams)) return json(res, 403, { error: 'Instructors only' }), true;
        await instructorRoute(req, res, pathname.slice('/api/class/'.length).split('/'));
      } else {
        const student = await studentFor(req, searchParams);
        if (!student) return json(res, 401, { error: 'This sign-in link is not valid any more. Ask your instructor for a new one.' }), true;
        await studentRoute(req, res, pathname.slice('/api/me'.length).split('/').filter(Boolean), student);
      }
    } catch (err) {
      json(res, err.status && err.status < 600 ? err.status : 500, { error: err.status ? err.message : 'Internal error' });
      if (!err.status) log(`error: ${err.stack ?? err}`);
    }
    return true;
  }

  async function instructorRoute(req, res, [what, id, action]) {
    const notFound = () => json(res, 404, { error: 'Not found' });
    if (what === 'students') {
      if (req.method === 'GET' && !id) {
        const counts = {};
        for (const s of await allSubs()) counts[s.studentId] = (counts[s.studentId] ?? 0) + 1;
        const { students } = await roster();
        return json(res, 200, { students: students.map((s) => ({ ...s, submissions: counts[s.id] ?? 0 })) });
      }
      if (req.method === 'POST' && !id) {
        const body = await readJson(req);
        const name = clean(body.name, 120);
        if (!name) return json(res, 400, { error: 'A student needs a name' });
        const email = clean(body.email, 200);
        const student = await changeRoster((data) => {
          const s = { id: newId(), name, email, token: newToken(), createdAt: new Date().toISOString() };
          data.students.push(s);
          return s;
        });
        return json(res, 200, { student });
      }
      if (req.method === 'POST' && ID_RE.test(String(id)) && (action === 'link' || action === 'remove')) {
        const student = await changeRoster((data) => {
          const i = data.students.findIndex((s) => s.id === id);
          if (i < 0) return null;
          if (action === 'remove') return data.students.splice(i, 1)[0];
          data.students[i].token = newToken();
          return data.students[i];
        });
        return student ? json(res, 200, { student: action === 'remove' ? { id: student.id, removed: true } : student }) : notFound();
      }
      return notFound();
    }
    if (what === 'assignments') {
      if (req.method === 'GET' && !id) return json(res, 200, await assignments());
      if (req.method === 'POST' && !id) {
        const body = await readJson(req, 256 * 1024);
        const title = clean(body.title, 160);
        if (!title) return json(res, 400, { error: 'An assignment needs a title' });
        const assignment = { id: newId(), title, instructions: clean(body.instructions, 4000), setup: cleanSetup(body.setup), archived: false, createdAt: new Date().toISOString() };
        await changeAssignments((data) => void data.assignments.unshift(assignment));
        return json(res, 200, { assignment });
      }
      if (req.method === 'POST' && ID_RE.test(String(id)) && !action) {
        const body = await readJson(req);
        const assignment = await changeAssignments((data) => {
          const a = data.assignments.find((x) => x.id === id);
          if (a && typeof body.archived === 'boolean') a.archived = body.archived;
          return a ?? null;
        });
        return assignment ? json(res, 200, { assignment }) : notFound();
      }
      return notFound();
    }
    if (what === 'submissions') {
      if (req.method === 'GET' && !id) return json(res, 200, { submissions: (await allSubs()).map(summary), outOf: OUT_OF, rubric: RUBRIC });
      const sub = await loadSub(id);
      if (!sub) return notFound();
      if (req.method === 'GET' && !action) return json(res, 200, { submission: sub, outOf: OUT_OF, rubric: RUBRIC });
      if (req.method === 'POST' && action === 'analyze') {
        await changeSub(id, (s) => void (s.ai = { ...(s.ai ?? {}), status: 'queued', error: null }));
        enqueue(id);
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && action === 'review') {
        const body = await readJson(req, 128 * 1024);
        const act = ['save', 'release', 'withdraw'].includes(body.action) ? body.action : 'save';
        const score = validScore(body.score);
        if (body.score != null && body.score !== '' && score === null) return json(res, 400, { error: `The score must be a number from 0 to ${OUT_OF}, in half points` });
        if (act === 'release' && score === null) return json(res, 400, { error: 'Give a score before releasing the grade' });
        const updated = await changeSub(id, (s) => {
          const now = new Date().toISOString();
          const before = s.review ?? {};
          s.review = {
            ...before,
            feedback: body.feedback != null ? clean(body.feedback, 20000) : before.feedback ?? '',
            score: body.score !== undefined ? score : before.score ?? null,
            updatedAt: now,
            status: act === 'release' ? 'released' : act === 'withdraw' ? 'draft' : before.status === 'released' ? 'released' : 'draft',
            releasedAt: act === 'release' ? now : act === 'withdraw' ? null : before.releasedAt ?? null,
          };
        });
        log(`review of ${id}: ${act}${act === 'release' ? ` (${score} / ${OUT_OF})` : ''}`);
        return json(res, 200, { submission: updated });
      }
      return notFound();
    }
    return notFound();
  }

  async function studentRoute(req, res, [what, id, action], student) {
    const notFound = () => json(res, 404, { error: 'Not found' });
    if (!what && req.method === 'GET') {
      const list = (await assignments()).assignments.filter((a) => !a.archived);
      return json(res, 200, { student: { name: student.name }, assignments: list.map(({ id: aid, title, instructions, setup }) => ({ id: aid, title, instructions, setup })) });
    }
    if (what === 'grades' && req.method === 'GET') {
      return json(res, 200, { grades: (await allSubs()).filter((s) => s.studentId === student.id).map(gradeView), outOf: OUT_OF });
    }
    if (what === 'submissions' && req.method === 'POST' && !id) {
      const body = await readJson(req, MAX_EVIDENCE);
      const assignment = (await assignments()).assignments.find((a) => a.id === body.assignmentId);
      if (!assignment) return json(res, 400, { error: 'Unknown assignment' });
      const ev = body.evidence && typeof body.evidence === 'object' ? body.evidence : {};
      const s = ev.session ?? {};
      const startedAt = Date.parse(s.startedAt), endedAt = Date.parse(s.endedAt);
      const sub = {
        id: newId(),
        studentId: student.id,
        studentName: student.name,
        assignmentId: assignment.id,
        assignmentTitle: assignment.title,
        submittedAt: new Date().toISOString(),
        session: {
          startedAt: s.startedAt ?? null,
          endedAt: s.endedAt ?? null,
          durationS: Number.isFinite(startedAt) && Number.isFinite(endedAt) ? Math.round((endedAt - startedAt) / 1000) : null,
          patient: clean(s.profile?.name ?? assignment.setup.profile?.name, 80),
          task: clean(s.taskLabel ?? '', 120),
          avatarMode: clean(s.avatarMode ?? assignment.setup.avatarMode, 20),
        },
        evidence: ev,
        recording: await recordingFor(body.recording?.ids),
        video: { status: body.video === 'coming' ? 'coming' : 'none', offsetS: Number.isFinite(Number(body.videoOffsetS)) ? Math.round(Number(body.videoOffsetS) * 10) / 10 : 0 },
        ai: { status: 'waiting' },
        review: { status: 'none', feedback: '', score: null },
      };
      await locked(() => save(subFile(sub.id), sub));
      log(`${student.name} submitted ${sub.id} (${assignment.title})`);
      if (sub.video.status === 'coming') waitForVideo(sub);
      else enqueue(sub.id);
      return json(res, 200, { id: sub.id });
    }
    if (what === 'submissions' && req.method === 'POST' && action === 'video') {
      const sub = await loadSub(id);
      if (!sub || sub.studentId !== student.id) return notFound();
      if (sub.video?.status === 'received') return json(res, 200, { ok: true, already: true });
      const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim();
      if (!/^(video|audio)\/(webm|mp4)$/.test(mime)) return json(res, 415, { error: 'Send the video as video/webm or video/mp4' });
      const name = `${sub.id}.video.${VIDEO_EXT(mime)}`;
      const file = path.join(subDir, name);
      let bytes = 0;
      try {
        await new Promise((resolve, reject) => {
          const out = createWriteStream(file, { mode: 0o600 });
          req.on('data', (c) => {
            bytes += c.length;
            if (bytes > MAX_VIDEO) {
              req.destroy();
              out.destroy();
              reject(Object.assign(new Error('The video copy is too large'), { status: 413 }));
            } else out.write(c);
          });
          req.on('end', () => out.end(resolve));
          req.on('error', reject);
          out.on('error', reject);
        });
      } catch (err) {
        await unlink(file).catch(() => {});
        throw err;
      }
      await changeSub(id, (s) => {
        s.video = { ...(s.video ?? {}), status: 'received', file: name, mime, bytes };
        s.ai = { ...(s.ai ?? {}), status: 'queued' };
      });
      log(`video copy for ${id}: ${(bytes / 1e6).toFixed(1)} MB`);
      enqueue(id);
      return json(res, 200, { ok: true, bytes });
    }
    return notFound();
  }

  return { handle, studentFor, resume, enqueue };
}
