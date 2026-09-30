// Records the student during a session: their camera (face and upper body) and BOTH voices, mixed inside the
// page (the student's microphone + the patient's voice as it is played), so the recording has the patient
// even when the student wears headphones. It starts when the session connects and stops at End session.
// While it runs, it sends the video to the server every 2 s (recordings.js), so a crash or a closed tab still
// leaves everything up to that moment. The pieces the server has not confirmed (and the first one, which holds
// the file's header) stay in the page and are offered as a download if the server could not take them all;
// confirmed pieces are let go, so a long session does not pile its whole video up in the tab's memory.
//
// MP4 (H.264 'avc1', which Chrome, Safari and QuickTime all play) cannot change picture size inside one file:
// frames after a change do not decode. ('avc3' can, but Safari/QuickTime cannot open it.) So if the camera
// changes resolution mid-session, the recording continues in a new part that starts at once, overlapping the
// old one by a moment, and every saved file stays playable.

const VIDEO_TYPES = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
// The copy for the AI's analysis (aiCopy): small, about 0.7 MB a minute, so a whole session fits in one request to
// Gemini (which looks at about one frame a second anyway). WebM first: it does not mind the camera changing size.
const AI_TYPES = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4'];
const AI_VIDEO_BPS = 72_000;
const AI_AUDIO_BPS = 24_000;
const AUDIO_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/webm'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sizeOf = (track) => {
  const { width, height } = track?.getSettings?.() ?? {};
  return width && height ? `${width}x${height}` : null;
};

export function pickRecordingType(hasVideo, isSupported = (t) => globalThis.MediaRecorder?.isTypeSupported?.(t)) {
  return (hasVideo ? VIDEO_TYPES : AUDIO_TYPES).find((t) => isSupported(t)) ?? '';
}

export class SessionRecorder {
  /**
   * onTick(seconds) every half second while recording; log(message) for the evidence record;
   * partMeta(startedAt, endedAt) → extra meta for each part's record as it closes (performance-time ms).
   */
  constructor({ onTick = () => {}, log = () => {}, fetchImpl = (...a) => fetch(...a), partMeta = () => ({}) } = {}) {
    Object.assign(this, { onTick, log, fetchImpl, partMeta });
    this.part = null; // the part being recorded
    this.parts = []; // parts already closed (only if the camera changed size)
    this.rolling = null;
    this.patientKeys = new Set();
    this.trackIds = new Set();
  }

  get active() {
    return this.part?.rec?.state === 'recording';
  }

  get seconds() {
    return this.startedAt ? (performance.now() - this.startedAt) / 1000 : 0;
  }

  /**
   * camera: MediaStream or null (then voices only); mic: the student's microphone stream or null;
   * patientSources(): the patient's audio as it plays now, [{ key, track }]; asked again every second, so a
   * voice that only starts later (Vidu's video arrives a few seconds in) is added when it appears.
   * aiCopy: also record a small copy for the AI's analysis, kept in the page (stop() returns it as `ai`).
   */
  async start({ camera = null, mic = null, patientSources = () => [], meta = {}, aiCopy = false }) {
    this.ctx = new AudioContext();
    await Promise.race([this.ctx.resume(), sleep(1000)]);
    this.dest = this.ctx.createMediaStreamDestination();
    const add = (track, gain = 1) => {
      const src = this.ctx.createMediaStreamSource(new MediaStream([track]));
      src.connect(new GainNode(this.ctx, { gain })).connect(this.dest);
    };
    const micTrack = mic?.getAudioTracks()[0];
    if (micTrack) add(micTrack);
    const attach = () => {
      for (const { key, track } of patientSources()) {
        // one track can play on two elements (an RTC SDK's own <audio> and the video): mix it in once
        if (!track || track.readyState === 'ended' || this.patientKeys.has(key) || this.trackIds.has(track.id)) continue;
        this.patientKeys.add(key);
        this.trackIds.add(track.id);
        add(track);
        this.log(`patient audio added to the recording (${key})`);
      }
    };
    attach();
    this.attachTimer = setInterval(attach, 1000);

    this.video = camera?.getVideoTracks()[0] ?? null;
    this.type = pickRecordingType(Boolean(this.video));
    this.tracks = [this.video, this.dest.stream.getAudioTracks()[0]].filter(Boolean);
    this.meta = { ...meta, video: Boolean(this.video), mic: Boolean(micTrack) };
    const part = this.openPart();
    try {
      await part.ready;
    } catch (err) {
      part.rec.stop();
      throw err;
    }
    this.part = part;
    this.startedAt = part.startedAt;
    if (aiCopy) this.ai = await this.startAiCopy();
    this.tickTimer = setInterval(() => this.onTick(this.seconds), 500);
    this.onTick(0);
    if (this.video && /mp4/.test(this.type)) {
      this.size = sizeOf(this.video);
      this.watchTimer = setInterval(() => this.checkSize(), 100);
    }
    this.log(`recording ${part.id} started (${this.type}, ${this.video ? `camera ${sizeOf(this.video) ?? ''}` : 'no camera'}, ${micTrack ? 'mic' : 'no mic'})`);
    return { id: part.id, file: part.file, type: this.type, aiCopy: Boolean(this.ai) };
  }

  /**
   * The small copy for the AI: the same voices, the camera scaled down to about 320x240 at a few frames a second
   * (a clone of the camera track, so the main recording keeps its quality), at a low bit rate. Kept in the page;
   * nothing here is sent until the session ends. Never fails the recording: without it the AI reads the record only.
   */
  async startAiCopy() {
    let video = null;
    try {
      if (this.video) {
        video = this.video.clone();
        await video.applyConstraints({ width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 5, max: 8 }, resizeMode: 'crop-and-scale' }).catch(() => {});
      }
      const tracks = [video, this.dest.stream.getAudioTracks()[0]].filter(Boolean);
      const type = AI_TYPES.find((t) => globalThis.MediaRecorder?.isTypeSupported?.(t)) ?? '';
      const rec = new MediaRecorder(new MediaStream(tracks), { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: AI_VIDEO_BPS, audioBitsPerSecond: AI_AUDIO_BPS });
      const ai = { rec, video, blobs: [], bytes: 0, type: rec.mimeType || type || 'video/webm', startedAt: performance.now() };
      ai.stopped = new Promise((resolve) => rec.addEventListener('stop', resolve, { once: true }));
      rec.ondataavailable = (e) => {
        if (!e.data?.size) return;
        ai.blobs.push(e.data);
        ai.bytes += e.data.size;
      };
      rec.start(5000);
      this.log(`AI copy started (${ai.type})`);
      return ai;
    } catch (err) {
      video?.stop();
      this.log(`no AI copy (${err.message})`);
      return null;
    }
  }

  /** Stop the AI copy and return it as one file (or null). */
  async stopAiCopy() {
    const ai = this.ai;
    this.ai = null;
    if (!ai) return null;
    try {
      if (ai.rec.state !== 'inactive') ai.rec.stop();
      await Promise.race([ai.stopped, sleep(3000)]);
    } catch {}
    ai.video?.stop();
    if (!ai.bytes) return null;
    const blob = new Blob(ai.blobs, { type: ai.type.split(';')[0] });
    blob.startedAt = ai.startedAt;
    return blob;
  }

  /** A new file on the server and a MediaRecorder feeding it. The recorder starts at once; its pieces wait for the file. */
  openPart() {
    const part = { id: null, file: null, seq: 0, failed: 0, blobs: [] };
    part.ready = (async () => {
      const res = await this.fetchImpl('/api/recordings/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mime: this.type || 'video/webm', meta: { ...this.meta, part: this.parts.length + (this.part ? 2 : 1) } }),
      });
      if (!res.ok) throw new Error(`the server did not start a recording (HTTP ${res.status})`);
      ({ id: part.id, file: part.file } = await res.json());
    })();
    part.chain = part.ready.catch(() => void part.failed++); // no file on the server: everything stays in the page
    part.rec = this.makeRecorder();
    part.stopped = new Promise((resolve) => part.rec.addEventListener('stop', resolve, { once: true }));
    this.type = part.rec.mimeType || this.type;
    part.rec.ondataavailable = (e) => e.data?.size && this.send(part, e.data);
    part.rec.start(2000);
    part.startedAt = performance.now();
    return part;
  }

  makeRecorder() {
    return new MediaRecorder(new MediaStream(this.tracks), { ...(this.type ? { mimeType: this.type } : {}), videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 128_000 });
  }

  /**
   * The camera changed resolution: stop the current part at once (frames of the new size must not reach it)
   * and start the next one in the same moment, so nothing is lost between them.
   */
  checkSize() {
    const now = sizeOf(this.video);
    if (!now || now === this.size || this.rolling || !this.part) return;
    this.log(`the camera changed from ${this.size} to ${now}: the recording continues in part ${this.parts.length + 2}`);
    this.size = now;
    const old = this.part;
    old.rec.stop();
    this.part = this.openPart();
    this.rolling = this.closePart(old, { endedBy: 'camera resolution change' })
      .then((r) => this.parts.push(r))
      .finally(() => (this.rolling = null));
  }

  /**
   * Each 2-second piece goes to the server in order; a piece that cannot be sent is retried, then counted.
   * A confirmed piece is let go (except the first: it holds the header the page's own copy needs to play).
   */
  send(part, blob) {
    const seq = part.seq++;
    part.blobs[seq] = blob;
    part.chain = part.chain.then(async () => {
      if (part.failed) return; // the server copy is already incomplete: keep the rest in the page only
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await this.fetchImpl(`/api/recordings/${part.id}/chunk?seq=${seq}`, { method: 'POST', body: blob });
          if (r.ok) {
            if (seq > 0) part.blobs[seq] = null;
            return;
          }
        } catch {}
        await sleep(400 * (attempt + 1));
      }
      part.failed++;
      part.firstUnsent ??= seq;
      this.log(`recording ${part.id}: piece ${seq} could not be sent; the rest of the video stays in the page`);
    });
  }

  /** Stop one part, wait for its last piece, close its server copy. Returns the server's record (+ a local copy if needed). */
  async closePart(part, meta = {}) {
    const seconds = part.startedAt ? (performance.now() - part.startedAt) / 1000 : 0;
    if (part.rec.state !== 'inactive') part.rec.stop();
    await part.stopped; // the last piece arrives just before 'stop'
    await part.chain;
    let record = null;
    if (part.id) {
      try {
        const r = await this.fetchImpl(`/api/recordings/${part.id}/finish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // which patient voices were mixed in (the page's own player, an avatar video's or RTC element's track)
        body: JSON.stringify({ seconds: Math.round(seconds * 10) / 10, meta: { ...meta, ...this.partMetaFor(part), patientAudio: [...this.patientKeys], piecesNotSent: part.failed } }),
        });
        if (r.ok) record = await r.json();
      } catch {}
    }
    const complete = Boolean(record) && !part.failed;
    // what the server lacks: the header piece plus every piece from the first one it did not get
    const local = complete ? null : new Blob(part.blobs.filter(Boolean), { type: this.type || 'video/webm' });
    part.blobs = [];
    this.log(`recording ${part.id} stopped after ${seconds.toFixed(1)} s${complete ? ', saved on the server' : ', kept in the page'}`);
    return { ...(record ?? { id: part.id, file: part.file }), seconds, complete, local, localFrom: local ? (part.firstUnsent ?? 0) * 2 : null };
  }

  /** The caller's extra meta for one part (its own time span), never failing the save. */
  partMetaFor(part) {
    try {
      return this.partMeta(part.startedAt, performance.now()) ?? {};
    } catch (err) {
      this.log(`recording ${part.id}: part details failed (${err.message})`);
      return {};
    }
  }

  /** End of the session. Returns the last part's record, with seconds for the whole session and every part. */
  async stop(meta = {}) {
    if (!this.part) return null;
    const seconds = this.seconds;
    clearInterval(this.tickTimer);
    clearInterval(this.watchTimer);
    clearInterval(this.attachTimer);
    const ai = this.stopAiCopy(); // at the same moment as the main recording
    await this.rolling;
    const last = await this.closePart(this.part, meta);
    this.part = null;
    this.ctx?.close().catch(() => {});
    const parts = [...this.parts, last];
    return { ...last, seconds, parts, complete: parts.every((p) => p.complete), ai: await ai };
  }
}
