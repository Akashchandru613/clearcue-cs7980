// Session recordings: the server API (recordings.js) and the page recorder's format choice and uploads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { recordingsApi } from '../../recordings.js';
import { pickRecordingType, SessionRecorder } from '../../public/js/session-recorder.js';

async function withServer(fn, opts = {}) {
  const dir = opts.dir ?? (await mkdtemp(path.join(os.tmpdir(), 'rec-test-')));
  const api = recordingsApi(dir, opts);
  const server = http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost');
    if (await api.handle(req, res, pathname, searchParams)) return;
    if (req.method === 'GET' && (await api.serve(req, res, pathname, searchParams))) return;
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, dir);
  } finally {
    server.close();
    if (!opts.dir) await rm(dir, { recursive: true, force: true });
  }
}

const post = (url, body, json = true) =>
  fetch(url, { method: 'POST', headers: json ? { 'Content-Type': 'application/json' } : {}, body: json ? JSON.stringify(body) : body });

test('recordings: start, pieces in order, finish, list, play back with ranges', async () => {
  await withServer(async (base, dir) => {
    const start = await (await post(`${base}/api/recordings/start`, { mime: 'video/mp4;codecs=avc1,mp4a.40.2', meta: { patient: 'Maria' } })).json();
    assert.match(start.id, /^[0-9TZ-]+-[0-9a-f]{6}$/);
    // its link carries its own token: without it, the video is not there
    assert.match(start.file, new RegExp(`^/recordings/${start.id}\\.mp4\\?t=[0-9a-f]{32}$`));
    assert.equal(start.file, `/recordings/${start.id}.mp4?t=${start.token}`);

    assert.equal((await post(`${base}/api/recordings/${start.id}/chunk?seq=0`, Buffer.from('hello '), false)).status, 200);
    // the same piece again (its answer was lost and the page retried): accepted, not stored twice
    const again = await post(`${base}/api/recordings/${start.id}/chunk?seq=0`, Buffer.from('hello '), false);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).duplicate, true);
    // a piece out of order is refused, so the file is never scrambled
    assert.equal((await post(`${base}/api/recordings/${start.id}/chunk?seq=2`, Buffer.from('x'), false)).status, 409);
    assert.equal((await post(`${base}/api/recordings/${start.id}/chunk?seq=1`, Buffer.from('world'), false)).status, 200);

    const rec = await (await post(`${base}/api/recordings/${start.id}/finish`, { seconds: 301.4, meta: { turns: 12 } })).json();
    assert.equal(rec.status, 'complete');
    assert.equal(rec.bytes, 11);
    assert.equal(rec.chunks, 2);
    assert.equal(rec.seconds, 301.4);
    assert.deepEqual(rec.meta, { patient: 'Maria', turns: 12 });
    assert.equal(await readFile(path.join(dir, `${start.id}.mp4`), 'utf8'), 'hello world');

    const list = await (await fetch(`${base}/api/recordings`)).json();
    assert.equal(list.recordings.length, 1);
    assert.equal(list.recordings[0].id, start.id);

    assert.equal((await fetch(`${base}/recordings/${start.id}.mp4`)).status, 404);
    assert.equal((await fetch(`${base}/recordings/${start.id}.mp4?t=${'0'.repeat(32)}`)).status, 404);
    const whole = await fetch(`${base}${start.file}`);
    assert.equal(whole.headers.get('content-type'), 'video/mp4');
    assert.equal(await whole.text(), 'hello world');
    const part = await fetch(`${base}${start.file}`, { headers: { Range: 'bytes=6-' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 6-10/11');
    assert.equal(await part.text(), 'world');
  });
});

test('recordings: unknown ids, bad paths and other sites are refused', async () => {
  await withServer(
    async (base) => {
      assert.equal((await post(`${base}/api/recordings/2026-01-01T00-00-00-000Z-abcdef/chunk?seq=0`, Buffer.from('x'), false)).status, 404);
      assert.equal((await post(`${base}/api/recordings/..%2F..%2Fetc/finish`, {})).status, 404);
      assert.equal((await fetch(`${base}/recordings/../server.js`)).status, 404);
      const other = await fetch(`${base}/api/recordings/start`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(other.status, 403);
    },
    { isAllowedOrigin: (o) => !o || o.startsWith('http://127.0.0.1') },
  );
});

test('pickRecordingType: MP4 first, then WebM; audio-only when there is no camera', () => {
  const chrome = (t) => t.startsWith('video/webm') || t.startsWith('audio/webm');
  const safari = (t) => t.startsWith('video/mp4') || t.startsWith('audio/mp4');
  assert.equal(pickRecordingType(true, chrome), 'video/webm;codecs=vp9,opus');
  assert.equal(pickRecordingType(true, safari), 'video/mp4;codecs=avc1.42E01F,mp4a.40.2');
  assert.equal(pickRecordingType(false, chrome), 'audio/webm;codecs=opus');
  assert.equal(pickRecordingType(true, () => false), '');
});

const fakePart = (id) => ({ id, file: `/recordings/${id}.mp4`, seq: 0, failed: 0, blobs: [], chain: Promise.resolve(), rec: { state: 'inactive' }, stopped: Promise.resolve(), startedAt: performance.now() });

test('SessionRecorder: pieces go up in order, a failed piece keeps the whole video in the page', async () => {
  const sent = [];
  let failFrom = Infinity;
  const fetchImpl = async (url, opts) => {
    const seq = Number(new URL(url, 'http://x').searchParams.get('seq'));
    if (url.includes('/chunk')) {
      if (seq >= failFrom) return { ok: false, status: 500 };
      sent.push(seq);
      await new Promise((r) => setTimeout(r, 5 - seq)); // later pieces answer faster: order must still hold
      return { ok: true };
    }
    if (url.endsWith('/finish')) return { ok: true, json: async () => ({ status: 'complete', body: JSON.parse(opts.body) }) };
    throw new Error(url);
  };
  const rec = new SessionRecorder({ fetchImpl });
  rec.type = 'video/mp4';
  rec.part = fakePart('r1');
  for (let i = 0; i < 4; i++) rec.send(rec.part, new Blob([`piece${i}`]));
  let out = await rec.stop();
  assert.deepEqual(sent, [0, 1, 2, 3]);
  assert.equal(out.complete, true);
  assert.equal(out.local, null);
  assert.equal(out.parts.length, 1);

  const rec2 = new SessionRecorder({ fetchImpl });
  rec2.type = 'video/mp4';
  rec2.part = fakePart('r2');
  failFrom = 1;
  sent.length = 0;
  for (let i = 0; i < 3; i++) rec2.send(rec2.part, new Blob([`p${i}`]));
  out = await rec2.stop();
  assert.deepEqual(sent, [0]);
  assert.equal(out.complete, false);
  assert.equal(await out.local.text(), 'p0p1p2'); // nothing lost: the page offers this as a download
  assert.equal(out.body.meta.piecesNotSent, 1);

  // confirmed pieces are let go (the first stays: its header lets the page's own copy play); a failure keeps
  // the header plus everything from the failed piece on, which is what the server lacks
  const rec3 = new SessionRecorder({ fetchImpl });
  rec3.type = 'video/mp4';
  rec3.part = fakePart('r3');
  failFrom = 2;
  sent.length = 0;
  for (let i = 0; i < 4; i++) rec3.send(rec3.part, new Blob([`q${i}`]));
  await rec3.part.chain;
  assert.deepEqual(rec3.part.blobs.map((b) => (b ? 'kept' : 'freed')), ['kept', 'freed', 'kept', 'kept']);
  out = await rec3.stop();
  assert.deepEqual(sent, [0, 1]);
  assert.equal(await out.local.text(), 'q0q2q3');
  assert.equal(out.localFrom, 4, 'the server has the first 4 s');
});

test('SessionRecorder: a long session does not keep the pieces the server has', async () => {
  const fetchImpl = async (url) => (url.endsWith('/finish') ? { ok: true, json: async () => ({ status: 'complete' }) } : { ok: true });
  const rec = new SessionRecorder({ fetchImpl });
  rec.type = 'video/mp4';
  rec.part = fakePart('long');
  for (let i = 0; i < 50; i++) rec.send(rec.part, new Blob([new Uint8Array(1000)]));
  await rec.part.chain;
  assert.equal(rec.part.blobs.filter(Boolean).length, 1, 'only the header piece is held');
  assert.equal((await rec.stop()).local, null);
});

test('SessionRecorder: when the camera changes resolution, part 2 starts and part 1 is closed', async () => {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, opts) => {
    calls.push(url.replace(/\?.*/, ''));
    if (url.endsWith('/start')) return { ok: true, json: async () => ({ id: `p${++n}`, file: `/recordings/p${n}.mp4`, part: JSON.parse(opts.body).meta.part }) };
    if (url.endsWith('/finish')) return { ok: true, json: async () => ({ id: url.split('/')[3], status: 'complete' }) };
    return { ok: true };
  };
  // each part's record gets its own details as it closes (the page: the expression timeline of that span)
  const spans = [];
  const rec = new SessionRecorder({ fetchImpl, partMeta: (a, b) => (spans.push([a, b]), { span: spans.length }) });
  let size = { width: 1280, height: 720 };
  rec.video = { getSettings: () => size };
  rec.type = 'video/mp4;codecs=avc1,mp4a.40.2';
  rec.meta = {};
  const recorders = [];
  rec.makeRecorder = () => {
    const r = { state: 'inactive', mimeType: rec.type, start: () => (r.state = 'recording'), stop: () => ((r.state = 'inactive'), r.onstop?.()), addEventListener: (_, fn) => (r.onstop = fn) };
    recorders.push(r);
    return r;
  };
  rec.part = rec.openPart();
  await rec.part.ready;
  rec.size = '1280x720';
  rec.checkSize(); // unchanged: nothing happens
  assert.equal(rec.rolling, null);
  size = { width: 640, height: 480 };
  rec.checkSize();
  rec.checkSize(); // a second check while the first change is handled does not open a third part
  assert.equal(recorders[0].state, 'inactive'); // part 1 stops in the same moment, before any network
  assert.equal(recorders[1].state, 'recording');
  await rec.rolling;
  await rec.part.ready;
  assert.equal(recorders.length, 2);
  assert.equal(recorders[0].state, 'inactive'); // part 1 stopped
  assert.equal(recorders[1].state, 'recording'); // part 2 runs
  assert.equal(rec.part.id, 'p2');
  assert.deepEqual(rec.parts.map((p) => p.id), ['p1']);
  const out = await rec.stop();
  assert.deepEqual(out.parts.map((p) => p.id), ['p1', 'p2']);
  assert.equal(out.complete, true);
  assert.deepEqual(calls, ['/api/recordings/start', '/api/recordings/start', '/api/recordings/p1/finish', '/api/recordings/p2/finish']);
  assert.equal(spans.length, 2, 'one call per part');
  assert.ok(spans.every(([a, b]) => b >= a));
});

test('recordings, hosted (chunked): each piece is its own file, played back in order, and a restart carries on', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rec-chunked-'));
  try {
    let start;
    await withServer(
      async (base) => {
        start = await (await post(`${base}/api/recordings/start`, { mime: 'video/mp4' })).json();
        await post(`${base}/api/recordings/${start.id}/chunk?seq=0`, Buffer.from('abc'), false);
        await post(`${base}/api/recordings/${start.id}/chunk?seq=1`, Buffer.from('def'), false);
        // stored as two files, nothing grows in memory or in a staging folder; playable while recording
        assert.deepEqual((await readdir(dir)).filter((n) => n.includes('.part-')).sort(), [`${start.id}.part-000000`, `${start.id}.part-000001`]);
        assert.equal(await (await fetch(`${base}${start.file}`)).text(), 'abcdef');
      },
      { dir, chunked: true },
    );
    // a new server (the instance restarted): it finds the pieces on disk and wants the next one
    await withServer(
      async (base) => {
        assert.equal((await post(`${base}/api/recordings/${start.id}/chunk?seq=1`, Buffer.from('def'), false)).status, 200, 'a piece it already has');
        assert.equal((await post(`${base}/api/recordings/${start.id}/chunk?seq=2`, Buffer.from('ghij'), false)).status, 200);
        const rec = await (await post(`${base}/api/recordings/${start.id}/finish`, { seconds: 6 })).json();
        assert.equal(rec.bytes, 10);
        assert.equal(rec.chunks, 3);
        assert.deepEqual(rec.pieces, [3, 3, 4]);
        assert.equal(await (await fetch(`${base}${start.file}`)).text(), 'abcdefghij');
        // a range across pieces
        const part = await fetch(`${base}${start.file}`, { headers: { Range: 'bytes=2-7' } });
        assert.equal(part.status, 206);
        assert.equal(part.headers.get('content-range'), 'bytes 2-7/10');
        assert.equal(await part.text(), 'cdefgh');
      },
      { dir, chunked: true },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('recordings, local (one file): a restart carries on from the count on disk', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rec-restart-'));
  try {
    let start;
    await withServer(async (base) => {
      start = await (await post(`${base}/api/recordings/start`, { mime: 'video/webm' })).json();
      await post(`${base}/api/recordings/${start.id}/chunk?seq=0`, Buffer.from('ab'), false);
    }, { dir });
    await withServer(async (base) => {
      assert.equal((await post(`${base}/api/recordings/${start.id}/chunk?seq=1`, Buffer.from('cd'), false)).status, 200);
      assert.equal((await (await post(`${base}/api/recordings/${start.id}/finish`, {})).json()).chunks, 2);
      assert.equal(await (await fetch(`${base}${start.file}`)).text(), 'abcd');
    }, { dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('recordings, hosted with one shared key: a page lists only its own recordings; staff see all', async () => {
  await withServer(
    async (base) => {
      const a = await (await post(`${base}/api/recordings/start`, { mime: 'video/mp4' })).json();
      const b = await (await post(`${base}/api/recordings/start`, { mime: 'video/mp4' })).json();
      const list = async (headers = {}, q = '') => (await (await fetch(`${base}/api/recordings${q}`, { headers })).json()).recordings.map((r) => r.id).sort();
      assert.deepEqual(await list(), [], 'no tokens: nothing');
      assert.deepEqual(await list({ 'x-recording-tokens': a.token }), [a.id], "another student's recording is not listed");
      assert.deepEqual(await list({ 'x-recording-tokens': `${a.token},${b.token}` }), [a.id, b.id].sort());
      assert.deepEqual(await list({}, '?admin=staff'), [a.id, b.id].sort());
      assert.equal((await fetch(`${base}${b.file}`)).status, 200, 'its own link still plays');
    },
    { privateList: true, isAdmin: (req, sp) => sp.get('admin') === 'staff' },
  );
});
