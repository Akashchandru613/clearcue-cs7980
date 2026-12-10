// Plays Gemini Live Avatar output: fragmented MP4 pieces (an init segment,
// then moof+mdat fragments) arriving as inlineData parts. Reported format:
// H.264 + AAC muxed, ~704x1280 @ 24 fps. Uses MSE in "sequence" mode so a
// new init segment per turn (with restarted timestamps) plays continuously.

const DEFAULT_VIDEO_CODEC = 'avc1.42c01f';
const DEFAULT_AUDIO_CODEC = 'mp4a.40.2';

function boxType(bytes, offset) {
  return String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
}

/** Classify a piece by its first box: 'init' | 'fragment' | null (not MP4). */
export function sniffMp4(bytes) {
  if (bytes.length < 8) return null;
  const type = boxType(bytes, 0);
  if (type === 'ftyp') return 'init';
  if (type === 'moof' || type === 'styp' || type === 'sidx' || type === 'emsg') return 'fragment';
  if (type === 'moov') return 'init';
  return null;
}

function* boxes(bytes, start, end) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) return;
    yield { type: boxType(bytes, offset), start: offset, body: offset + header, end: offset + size };
    offset += size;
  }
}

function findChild(bytes, parent, type) {
  for (const box of boxes(bytes, parent.body, parent.end)) if (box.type === type) return box;
  return null;
}

/** Read codecs and track kinds from an init segment. Returns null on structural errors. */
export function parseInit(bytes) {
  try {
    const root = { body: 0, end: bytes.length };
    const moov = findChild(bytes, root, 'moov');
    if (!moov) return null;
    const tracks = [];
    for (const trak of boxes(bytes, moov.body, moov.end)) {
      if (trak.type !== 'trak') continue;
      const mdia = findChild(bytes, trak, 'mdia');
      if (!mdia) continue;
      const hdlr = findChild(bytes, mdia, 'hdlr');
      const handler = hdlr ? boxType(bytes, hdlr.body + 4) : '????';
      const minf = findChild(bytes, mdia, 'minf');
      const stbl = minf && findChild(bytes, minf, 'stbl');
      const stsd = stbl && findChild(bytes, stbl, 'stsd');
      let codec;
      if (stsd) {
        const entry = boxes(bytes, stsd.body + 8, stsd.end).next().value;
        if (entry?.type === 'avc1' || entry?.type === 'avc3') {
          const avcC = findChild(bytes, { body: entry.body + 78, end: entry.end }, 'avcC');
          if (avcC) {
            const hex = (b) => b.toString(16).padStart(2, '0');
            codec = `${entry.type}.${hex(bytes[avcC.body + 1])}${hex(bytes[avcC.body + 2])}${hex(bytes[avcC.body + 3])}`;
          }
        } else if (entry?.type === 'mp4a') {
          codec = DEFAULT_AUDIO_CODEC;
        } else if (entry) {
          codec = entry.type;
        }
      }
      tracks.push({ handler, codec });
    }
    return { tracks, hasAudio: tracks.some((t) => t.handler === 'soun'), hasVideo: tracks.some((t) => t.handler === 'vide') };
  } catch {
    return null;
  }
}

function mimeFor(info) {
  if (!info) return `video/mp4; codecs="${DEFAULT_VIDEO_CODEC}, ${DEFAULT_AUDIO_CODEC}"`;
  const codecs = info.tracks
    .filter((t) => t.handler === 'vide' || t.handler === 'soun')
    .map((t) => t.codec ?? (t.handler === 'vide' ? DEFAULT_VIDEO_CODEC : DEFAULT_AUDIO_CODEC));
  return `video/mp4; codecs="${codecs.join(', ')}"`;
}

export class AvatarVideoPlayer {
  /**
   * @param {HTMLVideoElement} video
   * @param {{ onSpeaking?: (speaking: boolean) => void, onLog?: (msg: string) => void }} handlers
   */
  constructor(video, { onSpeaking, onLog } = {}) {
    this.video = video;
    this.onSpeaking = onSpeaking;
    this.onLog = onLog;
    this.MediaSourceImpl = window.ManagedMediaSource || window.MediaSource;
    this.stats = { pieces: 0, bytes: 0, inits: 0, dropped: 0, mime: '', hasAudio: null };
    this.speaking = false;
    this.reset();
    this.monitor = setInterval(() => this.checkSpeaking(), 100);
  }

  get supported() {
    return Boolean(this.MediaSourceImpl);
  }

  /** Does the MP4 carry the voice? (If so, PCM parts must not also be played.) */
  get carriesAudio() {
    return this.stats.hasAudio === true;
  }

  reset() {
    this.queue = [];
    this.sourceBuffer = null;
    this.currentMime = '';
    this.sawInit = false;
    this.lastInit = null;
    this.flushRequested = false;
    this.ready = new Promise((resolve) => {
      if (!this.MediaSourceImpl) return resolve();
      this.mediaSource = new this.MediaSourceImpl();
      this.mediaSource.addEventListener('sourceopen', () => resolve(), { once: true });
      if (window.ManagedMediaSource && this.mediaSource instanceof window.ManagedMediaSource) {
        this.video.disableRemotePlayback = true;
        this.video.srcObject = this.mediaSource;
      } else {
        if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
        this.objectUrl = URL.createObjectURL(this.mediaSource);
        this.video.src = this.objectUrl;
      }
    });
  }

  async append(bytes) {
    this.stats.pieces++;
    this.stats.bytes += bytes.byteLength;
    const kind = sniffMp4(bytes);
    if (kind === 'init') {
      this.sawInit = true;
      this.lastInit = bytes;
      this.stats.inits++;
      const info = parseInit(bytes);
      if (info) this.stats.hasAudio = info.hasAudio;
      this.queue.push({ op: 'init', bytes, mime: mimeFor(info) });
    } else if (!this.sawInit) {
      this.stats.dropped++;
      if (this.stats.dropped === 1) this.onLog?.('Dropped video fragments that arrived before an init segment');
      return;
    } else {
      this.queue.push({ op: 'append', bytes });
    }
    await this.ready;
    this.pump();
  }

  pump() {
    const sb = this.sourceBuffer;
    if (sb?.updating || this.flushRequested) return;
    const item = this.queue.shift();
    if (!item) return;

    try {
      if (item.op === 'init') {
        if (!this.sourceBuffer) {
          this.createSourceBuffer(item.mime);
        } else if (item.mime !== this.currentMime && typeof this.sourceBuffer.changeType === 'function') {
          this.sourceBuffer.changeType(item.mime);
          this.currentMime = item.mime;
          this.stats.mime = item.mime;
        }
        this.sourceBuffer.appendBuffer(item.bytes);
      } else if (item.op === 'append') {
        this.sourceBuffer.appendBuffer(item.bytes);
      } else if (item.op === 'remove') {
        this.sourceBuffer.remove(item.start, item.end);
      }
    } catch (err) {
      if (err.name === 'QuotaExceededError' && item.op !== 'remove') {
        const ct = this.video.currentTime;
        this.queue.unshift(item);
        if (ct > 2) this.queue.unshift({ op: 'remove', start: 0, end: ct - 2 });
        else this.onLog?.('Video buffer full');
      } else {
        this.onLog?.(`Video append failed: ${err.message}`);
      }
      setTimeout(() => this.pump(), 0);
    }
  }

  createSourceBuffer(mime) {
    let type = mime;
    if (!this.MediaSourceImpl.isTypeSupported(type)) {
      this.onLog?.(`MSE does not report support for ${type}; trying default`);
      type = `video/mp4; codecs="${DEFAULT_VIDEO_CODEC}, ${DEFAULT_AUDIO_CODEC}"`;
    }
    const sb = this.mediaSource.addSourceBuffer(type);
    sb.mode = 'sequence';
    sb.addEventListener('updateend', () => {
      this.afterUpdate();
      this.pump();
    });
    this.sourceBuffer = sb;
    this.currentMime = mime;
    this.stats.mime = mime;
  }

  afterUpdate() {
    const v = this.video;
    const buffered = v.buffered;
    if (buffered.length === 0) return;
    const end = buffered.end(buffered.length - 1);
    const lastStart = buffered.start(buffered.length - 1);
    // If playback is stalled in a gap before the newest media, jump forward to it.
    if ((v.paused || v.readyState < 3) && v.currentTime < lastStart) v.currentTime = lastStart;
    if (v.paused && end - v.currentTime > 0.08 && !this.flushRequested) v.play().catch(() => {});
    // Trim played media so long sessions don't hit the MSE quota.
    const start = buffered.start(0);
    if (v.currentTime - start > 10 && !this.queue.some((q) => q.op === 'remove')) {
      this.queue.push({ op: 'remove', start, end: v.currentTime - 5 });
    }
  }

  /** Barge-in: drop unplayed media and continue new media from the playhead. */
  flush() {
    const sb = this.sourceBuffer;
    this.queue = this.queue.filter((q) => q.op === 'init').slice(-1);
    if (!sb) return;
    try {
      if (sb.updating) sb.abort();
      const v = this.video;
      // Pause first, or the element keeps playing already-decoded audio.
      v.pause();
      const ct = v.currentTime;
      const buffered = sb.buffered;
      const end = buffered.length ? buffered.end(buffered.length - 1) : 0;
      if (end > ct + 0.05) {
        this.flushRequested = true;
        const onDone = () => {
          if (sb.updating) return; // the abort's own updateend; wait for the remove
          sb.removeEventListener('updateend', onDone);
          try {
            // In sequence mode this also resets the group start, so new media
            // starts at the playhead instead of after the removed range.
            sb.timestampOffset = ct;
          } catch {}
          this.flushRequested = false;
          this.pump();
        };
        sb.addEventListener('updateend', onDone);
        sb.remove(ct + 0.02, end);
      }
    } catch (err) {
      this.onLog?.(`Video flush failed (${err.message}); resetting player`);
      this.reset();
      if (this.lastInit) this.append(this.lastInit);
    }
  }

  checkSpeaking() {
    const v = this.video;
    const buffered = v.buffered;
    const ahead = buffered.length ? buffered.end(buffered.length - 1) - v.currentTime : 0;
    const speaking = !v.paused && ahead > 0.04 && v.readyState >= 3;
    if (speaking !== this.speaking) {
      this.speaking = speaking;
      this.onSpeaking?.(speaking);
    }
  }

  quality() {
    const q = this.video.getVideoPlaybackQuality?.();
    return {
      ...this.stats,
      width: this.video.videoWidth,
      height: this.video.videoHeight,
      droppedFrames: q?.droppedVideoFrames ?? null,
      totalFrames: q?.totalVideoFrames ?? null,
    };
  }

  destroy() {
    clearInterval(this.monitor);
    this.video.removeAttribute('src');
    this.video.srcObject = null;
    this.video.load();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
  }
}
