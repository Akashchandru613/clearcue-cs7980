// The class (classroom.js): the roster and its sign-in links, assignments, a student's submission and its AI
// analysis, and the grade the student sees only once the instructor releases it. Plus the rubric's arithmetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { classroomApi } from '../../classroom.js';
import { RUBRIC, suggestedScore, validScore } from '../../public/js/rubric.js';

const MARIA = { id: 'maria', name: 'Maria', age: 68, aphasiaType: 'broca', severity: 'severe' };
const SETUP = { profile: MARIA, avatarMode: '3d', taskId: 'naming', backend: 'vertex', coach: { pace: true, face: false } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The class API on a temporary folder, the instructor being whoever sends x-teacher: yes. */
async function withClass(fn, { analyze, videoWaitMs } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'class-test-'));
  const recDir = path.join(dir, 'recordings');
  await mkdir(recDir);
  const calls = [];
  const api = classroomApi(path.join(dir, 'class'), {
    isInstructor: (req) => req.headers['x-teacher'] === 'yes',
    recordingsDir: recDir,
    videoWaitMs,
    analyze:
      analyze ??
      (async ({ submission, videoPath }) => {
        calls.push({ id: submission.id, video: videoPath ? (await readFile(videoPath)).toString() : null });
        return {
          model: 'test',
          usedVideo: Boolean(videoPath),
          analysis: {
            summary: 'Kind and patient.',
            criteria: RUBRIC.map((c) => ({ id: c.id, score: c.id === 'cueing' ? 4 : 8, observed: c.id !== 'task', rationale: `About ${c.id}.` })),
            strengths: ['Waited for her.'],
            improvements: ['Cue before giving the word.'],
            feedbackDraft: 'You gave Maria time.',
          },
        };
      }),
  });
  const server = http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (await api.handle(req, res, pathname, searchParams)) return;
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { body, teacher = false, token = null, raw = null, type = null } = {}) => {
    const headers = {};
    if (teacher) headers['x-teacher'] = 'yes';
    if (token) headers['x-student-token'] = token;
    if (body) headers['Content-Type'] = 'application/json';
    if (type) headers['Content-Type'] = type;
    const res = await fetch(base + url, { method, headers, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  try {
    await fn({ call, dir, recDir, calls, api });
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Until the analysis queue has finished (it runs in the background). */
async function settle(call, id) {
  for (let i = 0; i < 100; i++) {
    const { body } = await call('GET', `/api/class/submissions/${id}`, { teacher: true });
    if (!['waiting', 'queued', 'analyzing'].includes(body.submission.ai.status)) return body.submission;
    await sleep(20);
  }
  throw new Error('the analysis never finished');
}

const evidence = (extra = {}) => ({
  session: { startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T10:06:30.000Z', profile: { name: 'Maria' }, taskLabel: 'Object naming', backend: 'vertex' },
  turns: [{ role: 'learner', text: 'Hi Maria', startedAt: 1000 }],
  stats: { learnerTurns: 1, patientTurns: 0, interruptions: 0, cues: 0 },
  ...extra,
});

test('rubric: the suggested grade is the weighted mean of the observed skills, in half points', () => {
  assert.equal(suggestedScore(RUBRIC.map((c) => ({ id: c.id, score: 8, observed: true }))), 8);
  // a skill not observed is left out; the others count for more
  const mixed = RUBRIC.map((c) => ({ id: c.id, score: c.id === 'cueing' ? 4 : 8, observed: c.id !== 'task' }));
  const w = RUBRIC.filter((c) => c.id !== 'task');
  const expected = Math.round((w.reduce((a, c) => a + c.weight * (c.id === 'cueing' ? 4 : 8), 0) / w.reduce((a, c) => a + c.weight, 0)) * 2) / 2;
  assert.equal(suggestedScore(mixed), expected);
  assert.equal(suggestedScore([]), null);
  assert.ok(Math.abs(RUBRIC.reduce((a, c) => a + c.weight, 0) - 1) < 1e-9, 'the weights add up to 1');
  assert.equal(validScore('7.5'), 7.5);
  assert.equal(validScore(7.3), null);
  assert.equal(validScore(11), null);
  assert.equal(validScore(-1), null);
  assert.equal(validScore(''), null);
});

test('class: the roster makes personal links; only the instructor manages it; a new link ends the old one', async () => {
  await withClass(async ({ call }) => {
    assert.equal((await call('GET', '/api/class/students')).status, 403);
    assert.equal((await call('POST', '/api/class/students', { teacher: true, body: { name: '' } })).status, 400);
    const { body } = await call('POST', '/api/class/students', { teacher: true, body: { name: 'Ana Lopez', email: 'ana@example.edu' } });
    const ana = body.student;
    assert.match(ana.token, /^[A-Za-z0-9_-]{24}$/);
    // the student's link signs them in; it is not an instructor's
    const me = await call('GET', '/api/me', { token: ana.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.student.name, 'Ana Lopez');
    assert.equal(me.body.student.token, undefined, 'the page is never told the token or the email');
    assert.equal((await call('GET', '/api/class/students', { token: ana.token })).status, 403);
    assert.equal((await call('GET', '/api/class/students', { token: ana.token, teacher: true })).status, 403, 'a student link never counts as the instructor');
    assert.equal((await call('GET', '/api/me', { token: 'x'.repeat(24) })).status, 401);
    // a new link: the old one stops working
    const fresh = (await call('POST', `/api/class/students/${ana.id}/link`, { teacher: true })).body.student;
    assert.notEqual(fresh.token, ana.token);
    await sleep(3100); // past the roster cache
    assert.equal((await call('GET', '/api/me', { token: ana.token })).status, 401);
    assert.equal((await call('GET', '/api/me', { token: fresh.token })).status, 200);
    const list = (await call('GET', '/api/class/students', { teacher: true })).body.students;
    assert.equal(list.length, 1);
    assert.equal(list[0].submissions, 0);
  });
});

test('class: assignments: created by the instructor, kept to what the page uses, archived ones hidden from students', async () => {
  await withClass(async ({ call }) => {
    const ana = (await call('POST', '/api/class/students', { teacher: true, body: { name: 'Ana' } })).body.student;
    assert.equal((await call('POST', '/api/class/assignments', { teacher: true, body: { title: 'No patient', setup: {} } })).status, 400);
    const a = (await call('POST', '/api/class/assignments', { teacher: true, body: { title: 'Week 3', instructions: 'Name the pictures.', setup: { ...SETUP, avatarMode: 'nope', extra: 'dropped' } } })).body.assignment;
    assert.equal(a.setup.avatarMode, 'vidu', 'Vidu S2 is the only avatar, whatever the setup says');
    assert.equal(a.setup.extra, undefined);
    assert.deepEqual(a.setup.taskIds, ['naming'], 'one task: a list of one');
    const multi = (await call('POST', '/api/class/assignments', { teacher: true, body: { title: 'Two tasks', setup: { ...SETUP, taskIds: ['naming', 'completion', 'naming', 'bad id!'] } } })).body.assignment;
    assert.deepEqual(multi.setup.taskIds, ['naming', 'completion'], 'several tasks, in order, without repeats or bad ids');
    assert.equal(multi.setup.taskId, 'naming');
    await call('POST', `/api/class/assignments/${multi.id}`, { teacher: true, body: { archived: true } });
    assert.equal(a.setup.coach.face, false);
    let mine = (await call('GET', '/api/me', { token: ana.token })).body.assignments;
    assert.deepEqual(mine.map((x) => x.title), ['Week 3']);
    await call('POST', `/api/class/assignments/${a.id}`, { teacher: true, body: { archived: true } });
    mine = (await call('GET', '/api/me', { token: ana.token })).body.assignments;
    assert.equal(mine.length, 0);
    assert.equal((await call('POST', '/api/class/assignments', { token: ana.token, body: { title: 'x', setup: SETUP } })).status, 403);
  });
});

test('class: a session goes to the instructor with the AI analysis; the student sees nothing until it is released', async () => {
  await withClass(async ({ call, recDir, calls }) => {
    const ana = (await call('POST', '/api/class/students', { teacher: true, body: { name: 'Ana' } })).body.student;
    const ben = (await call('POST', '/api/class/students', { teacher: true, body: { name: 'Ben' } })).body.student;
    const a = (await call('POST', '/api/class/assignments', { teacher: true, body: { title: 'Week 3', setup: SETUP } })).body.assignment;
    // the recording, as the recordings store has it (the page only names it)
    const recId = '2026-12-01T10-00-01-000Z-abc123';
    await writeFile(path.join(recDir, `${recId}.json`), JSON.stringify({ id: recId, file: `/recordings/${recId}.mp4?t=${'a'.repeat(32)}`, mime: 'video/mp4', seconds: 389, status: 'complete' }));

    assert.equal((await call('POST', '/api/me/submissions', { token: ana.token, body: { assignmentId: 'nope', evidence: evidence() } })).status, 400);
    const { body } = await call('POST', '/api/me/submissions', { token: ana.token, body: { assignmentId: a.id, evidence: evidence(), recording: { ids: [recId, '../../etc/passwd'] }, video: 'coming', videoOffsetS: 1.24 } });
    const id = body.id;
    let sub = (await call('GET', `/api/class/submissions/${id}`, { teacher: true })).body.submission;
    assert.equal(sub.studentName, 'Ana');
    assert.equal(sub.session.durationS, 390);
    assert.equal(sub.recording.parts.length, 1, 'only a real recording id is kept');
    assert.equal(sub.recording.parts[0].file, `/recordings/${recId}.mp4?t=${'a'.repeat(32)}`);
    assert.equal(sub.video.offsetS, 1.2);
    assert.equal(sub.ai.status, 'waiting', 'the analysis waits for the video copy');

    // another student cannot add to it; the video copy must be a video
    assert.equal((await call('POST', `/api/me/submissions/${id}/video`, { token: ben.token, raw: 'x', type: 'video/webm' })).status, 404);
    assert.equal((await call('POST', `/api/me/submissions/${id}/video`, { token: ana.token, raw: 'x', type: 'text/plain' })).status, 415);
    assert.equal((await call('POST', `/api/me/submissions/${id}/video`, { token: ana.token, raw: 'VIDEO BYTES', type: 'video/webm' })).status, 200);
    sub = await settle(call, id);
    assert.equal(sub.ai.status, 'done');
    assert.equal(calls[0].video, 'VIDEO BYTES', 'the AI got the video copy');
    assert.equal(sub.ai.usedVideo, true);
    assert.equal(sub.ai.analysis.criteria.length, RUBRIC.length);
    assert.equal(sub.ai.analysis.criteria.find((c) => c.id === 'task').score, null);
    assert.equal(sub.ai.suggestedScore, suggestedScore(sub.ai.analysis.criteria));

    // the student: awaiting review, no analysis, no evidence, no draft
    let grades = (await call('GET', '/api/me/grades', { token: ana.token })).body.grades;
    assert.deepEqual(Object.keys(grades[0]).sort(), ['assignmentTitle', 'durationS', 'id', 'status', 'submittedAt']);
    assert.equal(grades[0].status, 'awaiting');
    assert.equal((await call('GET', '/api/me/grades', { token: ben.token })).body.grades.length, 0, 'another student sees none of it');

    // a draft is still not the student's
    assert.equal((await call('POST', `/api/class/submissions/${id}/review`, { teacher: true, body: { action: 'release', feedback: 'x', score: null } })).status, 400, 'no release without a score');
    assert.equal((await call('POST', `/api/class/submissions/${id}/review`, { teacher: true, body: { action: 'save', feedback: 'x', score: 7.3 } })).status, 400);
    await call('POST', `/api/class/submissions/${id}/review`, { teacher: true, body: { action: 'save', feedback: 'Draft words', score: 7 } });
    grades = (await call('GET', '/api/me/grades', { token: ana.token })).body.grades;
    assert.equal(grades[0].status, 'awaiting');
    assert.equal(grades[0].feedback, undefined);

    // released: the score and the instructor's words, nothing else
    await call('POST', `/api/class/submissions/${id}/review`, { teacher: true, body: { action: 'release', feedback: 'You gave Maria time to answer.', score: 8.5 } });
    grades = (await call('GET', '/api/me/grades', { token: ana.token })).body.grades;
    assert.equal(grades[0].status, 'graded');
    assert.equal(grades[0].score, 8.5);
    assert.equal(grades[0].outOf, 10);
    assert.equal(grades[0].feedback, 'You gave Maria time to answer.');
    assert.ok(!JSON.stringify(grades).includes('Kind and patient'), 'the AI analysis never reaches the student');
    // withdrawn: back to awaiting
    await call('POST', `/api/class/submissions/${id}/review`, { teacher: true, body: { action: 'withdraw' } });
    grades = (await call('GET', '/api/me/grades', { token: ana.token })).body.grades;
    assert.equal(grades[0].status, 'awaiting');

    const list = (await call('GET', '/api/class/submissions', { teacher: true })).body;
    assert.equal(list.submissions[0].ai.suggestedScore, sub.ai.suggestedScore);
    assert.equal(list.submissions[0].review.status, 'draft');
    assert.equal((await call('GET', '/api/class/submissions', { token: ana.token })).status, 403);
  });
});

test('class: without a video copy the analysis runs at once; a copy that never arrives is not waited for forever', async () => {
  await withClass(
    async ({ call, calls }) => {
      const ana = (await call('POST', '/api/class/students', { teacher: true, body: { name: 'Ana' } })).body.student;
      const a = (await call('POST', '/api/class/assignments', { teacher: true, body: { title: 'Week 3', setup: SETUP } })).body.assignment;
      const none = (await call('POST', '/api/me/submissions', { token: ana.token, body: { assignmentId: a.id, evidence: evidence(), video: 'none' } })).body.id;
      let sub = await settle(call, none);
      assert.equal(sub.ai.status, 'done');
      assert.equal(calls.at(-1).video, null);
      // the page closed before sending its copy: analysed without it after the wait
      const lost = (await call('POST', '/api/me/submissions', { token: ana.token, body: { assignmentId: a.id, evidence: evidence(), video: 'coming' } })).body.id;
      await sleep(150);
      sub = await settle(call, lost);
      assert.equal(sub.ai.status, 'done');
      assert.equal(sub.video.status, 'missing');
    },
    { videoWaitMs: 60 },
  );
});

test('class: a failed analysis is shown to the instructor and can be run again', async () => {
  let fail = true;
  await withClass(
    async ({ call }) => {
      const ana = (await call('POST', '/api/class/students', { teacher: true, body: { name: 'Ana' } })).body.student;
      const a = (await call('POST', '/api/class/assignments', { teacher: true, body: { title: 'Week 3', setup: SETUP } })).body.assignment;
      const id = (await call('POST', '/api/me/submissions', { token: ana.token, body: { assignmentId: a.id, evidence: evidence(), video: 'none' } })).body.id;
      let sub = await settle(call, id);
      assert.equal(sub.ai.status, 'failed');
      assert.match(sub.ai.error, /quota/);
      fail = false;
      await call('POST', `/api/class/submissions/${id}/analyze`, { teacher: true });
      sub = await settle(call, id);
      assert.equal(sub.ai.status, 'done');
      assert.equal(sub.ai.suggestedScore, 6);
    },
    {
      analyze: async () => {
        if (fail) throw new Error('quota exceeded');
        return { model: 'test', usedVideo: false, analysis: { summary: 's', criteria: RUBRIC.map((c) => ({ id: c.id, score: 6, observed: true })), strengths: [], improvements: [], feedbackDraft: 'f' } };
      },
    },
  );
});

test('class: ids from a request never reach the file system; the files are private', async () => {
  await withClass(async ({ call, dir }) => {
    for (const bad of ['..%2F..%2Froster', '../roster', 'ZZZZ', '0123456789abcdef0']) {
      assert.equal((await call('GET', `/api/class/submissions/${bad}`, { teacher: true })).status, 404, bad);
    }
    await call('POST', '/api/class/students', { teacher: true, body: { name: 'Ana' } });
    const files = await readdir(path.join(dir, 'class'));
    assert.ok(files.includes('roster.json'));
    assert.ok(!files.some((f) => f.includes('.tmp-')), 'no half-written file left behind');
  });
});
