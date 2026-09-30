// Session recordings: the page records the student (camera + both voices, session-recorder.js) and sends
// the video here a couple of seconds at a time while the session runs, so a crash or a closed tab still
// leaves everything up to that moment on disk. Stored in recordings/ next to this file (gitignored: it is
// student video), one video per session plus a small JSON record; played back with range requests so the
// video can be scrubbed. VOICE will replace this with its own upload endpoint.
//
//   POST /api/recordings/start            { mime, meta }      → { id, file }
//   POST /api/recordings/<id>/chunk?seq=n  raw bytes, in order (a piece sent again is accepted as already stored)
//   POST /api/recordings/<id>/finish       { seconds, meta }   → the record
//   GET  /api/recordings                   → the records, newest first (see privateList)
//   GET  /recordings/<id>.<ext>?t=<token>  → the video (Range supported)
//
// Every recording gets its own random token, part of its `file` link: only someone given that link can play
// it. With privateList (a hosted copy, whose one access key every student's link carries), the list shows only
// the recordings whose tokens the page sends (x-recording-tokens: the ones it made itself), or every one to
// isAdmin (the staff key); on this computer it lists them all.
//
// chunked (hosted, where `dir` is a mounted storage bucket): each piece is stored as its own small file
// (<id>.part-000012) and the video is served by reading them in order. Appending to one bucket file would
// rewrite it on every piece, and growing it in the container's /tmp instead (memory on Cloud Run) ran a long
// session out of memory and lost it on any restart. On this computer the pieces are appended to one file.
import { mkdir, readFile, writeFile, appendFile, readdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const MAX_CHUNK = 32 * 1024 * 1024;
const ID_RE = /^[0-9TZ-]+-[0-9a-f]{6}$/;
const EXT = (mime) => (/^video\/mp4|^audio\/mp4/.test(mime) ? 'mp4' : /^audio\//.test(mime) ? 'weba' : 'webm');
const TYPE = { mp4: 'video/mp4', webm: 'video/webm', weba: 'audio/webm' };
const partName = (id, seq) => `${id}.part-${String(seq).padStart(6, '0')}`;
const sameToken = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function recordingsApi(dir, { log = () => {}, isAllowedOrigin = () => true, chunked = false, privateList = false, isAdmin = () => false } = {}) {
  // privateList: true / false, or per request (req, searchParams) → boolean (a student's sign-in link: always private)
  const isPrivate = (req, searchParams) => (typeof privateList === 'function' ? Boolean(privateList(req, searchParams)) : privateList);
  const expected = new Map(); // id → next piece number (also kept on disk, so a restart carries on)
  const json = (res, status, body) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
  const readJson = async (req, limit = 256 * 1024) => {
    let n = 0;
    const parts = [];
    for await (const c of req) {
      n += c.length;
      if (n > limit) throw Object.assign(new Error('Body too large'), { status: 413 });
      parts.push(c);
    }
    return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
  };
  const recordPath = (id) => path.join(dir, `${id}.json`);
  const loadRecord = async (id) => JSON.parse(await readFile(recordPath(id), 'utf8'));
  const saveRecord = (record) => writeFile(recordPath(record.id), JSON.stringify(record, null, 2));
  const videoPath = (record) => path.join(dir, path.basename(record.file.split('?')[0]));
  /** The pieces stored so far (chunked), in order, with their sizes. */
  const pieces = async (id) => {
    const names = (await readdir(dir)).filter((n) => n.startsWith(`${id}.part-`)).sort();
    const out = [];
    for (const name of names) out.push({ file: path.join(dir, name), size: (await stat(path.join(dir, name))).size });
    return out;
  };
  /** The next piece the server wants: in memory, else from what is on disk (after a restart). */
  const nextSeq = async (record) => {
    if (expected.has(record.id)) return expected.get(record.id);
    const n = chunked ? (await pieces(record.id)).length : record.chunks ?? 0;
    expected.set(record.id, n);
    return n;
  };

  /** GET /recordings/<file>?t=<token>: the video, with range requests. Returns false if it is not a recording URL. */
  async function serve(req, res, pathname, searchParams = new URLSearchParams()) {
    const m = /^\/recordings\/([0-9TZ-]+-[0-9a-f]{6})\.(mp4|webm|weba)$/.exec(pathname);
    if (!m) return false;
    const notFound = () => (res.writeHead(404).end('Not found'), true);
    const record = await loadRecord(m[1]).catch(() => null);
    if (!record || !record.file.startsWith(`/recordings/${m[1]}.${m[2]}`)) return notFound();
    // its own token (recordings made before tokens existed: only on this computer, or for staff)
    const allowed = record.token ? sameToken(searchParams.get('t'), record.token) : !isPrivate(req, searchParams) || isAdmin(req, searchParams);
    if (!allowed) return notFound();
    let files;
    try {
      if (chunked || record.chunked) {
        files = record.status === 'complete' && Array.isArray(record.pieces) ? record.pieces.map((size, i) => ({ file: path.join(dir, partName(record.id, i)), size })) : await pieces(record.id);
      } else {
        const file = videoPath(record);
        files = [{ file, size: (await stat(file)).size }];
      }
    } catch {
      return notFound();
    }
    const size = files.reduce((n, f) => n + f.size, 0);
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
    const headers = { 'Content-Type': TYPE[m[2]], 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    let start = 0, end = size - 1;
    if (range && size) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
      if (start >= size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
        return true;
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    } else res.writeHead(200, { ...headers, 'Content-Length': size });
    if (!size) return res.end(), true;
    // the bytes start..end, read across the files in order; stops when the player goes away
    let current = null, gone = false, failed = false;
    res.on('close', () => {
      gone = true;
      current?.destroy();
    });
    let at = 0;
    for (const f of files) {
      const from = at;
      at += f.size;
      const a = Math.max(start, from), b = Math.min(end, at - 1);
      if (a > b) continue;
      if (gone) break;
      const ok = await new Promise((resolve) => {
        current = createReadStream(f.file, { start: a - from, end: b - from });
        current.on('error', () => resolve(false));
        current.on('end', () => resolve(true));
        current.on('close', () => resolve(!gone));
        current.pipe(res, { end: false });
      });
      if (!ok) {
        failed = true;
        break;
      }
    }
    current = null;
    if (gone) return true;
    if (failed) res.destroy(); // a piece could not be read: cut the answer short rather than send a wrong length
    else res.end();
    return true;
  }

  /** /api/recordings…: returns false if it is not a recordings API path. */
  async function handle(req, res, pathname, searchParams) {
    if (!pathname.startsWith('/api/recordings')) return false;
    try {
      if (req.method === 'GET' && pathname === '/api/recordings') {
        await mkdir(dir, { recursive: true });
        const mine = new Set(String(req.headers['x-recording-tokens'] ?? '').split(',').map((t) => t.trim()).filter(Boolean));
        const all = !isPrivate(req, searchParams) || isAdmin(req, searchParams);
        const records = [];
        for (const name of (await readdir(dir)).filter((n) => n.endsWith('.json'))) {
          try {
            const r = JSON.parse(await readFile(path.join(dir, name), 'utf8'));
            if (all || (r.token && mine.has(r.token))) records.push(r);
          } catch {}
        }
        records.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
        return json(res, 200, { recordings: records }), true;
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' }), true;
      if (!isAllowedOrigin(req.headers.origin, req)) return json(res, 403, { error: 'Forbidden origin' }), true;
      if (pathname === '/api/recordings/start') {
        const body = await readJson(req);
        const mime = String(body.mime ?? 'video/webm').slice(0, 100);
        const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
        const token = crypto.randomBytes(16).toString('hex');
        const ext = EXT(mime);
        await mkdir(dir, { recursive: true });
        if (!chunked) await writeFile(path.join(dir, `${id}.${ext}`), Buffer.alloc(0));
        const record = { id, file: `/recordings/${id}.${ext}?t=${token}`, token, mime, status: 'recording', startedAt: new Date().toISOString(), bytes: 0, chunks: 0, ...(chunked ? { chunked: true } : {}), meta: body.meta ?? {} };
        await saveRecord(record);
        expected.set(id, 0);
        log(`recording ${id} started (${mime})`);
        return json(res, 200, { id, file: record.file, token }), true;
      }
      const m = /^\/api\/recordings\/([^/]+)\/(chunk|finish)$/.exec(pathname);
      if (!m || !ID_RE.test(m[1])) return json(res, 404, { error: 'Not found' }), true;
      const id = m[1];
      const record = await loadRecord(id).catch(() => null);
      if (!record) return json(res, 404, { error: 'No such recording' }), true;
      if (m[2] === 'chunk') {
        const seq = Number(searchParams.get('seq'));
        const want = await nextSeq(record);
        // a piece sent again (its answer was lost, so the page retried) is already stored
        if (Number.isInteger(seq) && seq >= 0 && seq < want) {
          for await (const _ of req);
          return json(res, 200, { ok: true, seq, duplicate: true }), true;
        }
        if (seq !== want) return json(res, 409, { error: `Expected chunk ${want}, got ${seq}`, expected: want }), true;
        const parts = [];
        let n = 0;
        for await (const c of req) {
          n += c.length;
          if (n > MAX_CHUNK) return json(res, 413, { error: 'Chunk too large' }), true;
          parts.push(c);
        }
        if (chunked) await writeFile(path.join(dir, partName(id, seq)), Buffer.concat(parts));
        else {
          await appendFile(videoPath(record), Buffer.concat(parts));
          // the count on disk, so a restarted server knows which piece comes next
          record.chunks = want + 1;
          await saveRecord(record);
        }
        expected.set(id, want + 1);
        return json(res, 200, { ok: true, seq }), true;
      }
      const body = await readJson(req);
      let size;
      const extra = {};
      if (chunked || record.chunked) {
        const got = await pieces(id);
        size = got.reduce((s, p) => s + p.size, 0);
        extra.pieces = got.map((p) => p.size);
        extra.chunks = got.length;
      } else {
        size = (await stat(videoPath(record))).size;
        extra.chunks = await nextSeq(record);
      }
      Object.assign(record, { status: 'complete', endedAt: new Date().toISOString(), seconds: Number(body.seconds) || null, bytes: size, ...extra, meta: { ...record.meta, ...(body.meta ?? {}) } });
      await saveRecord(record);
      expected.delete(id);
      log(`recording ${id} saved: ${record.seconds ?? '?'} s, ${(size / 1e6).toFixed(1)} MB, ${record.chunks} chunks`);
      return json(res, 200, record), true;
    } catch (err) {
      json(res, err.status ?? 500, { error: err.message });
      return true;
    }
  }

  return { handle, serve };
}
