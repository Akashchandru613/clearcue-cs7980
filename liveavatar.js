// HeyGen LiveAvatar (docs.liveavatar.com) in LITE ("avatar only") mode: Gemini Live stays the
// patient's brain and voice, and LiveAvatar renders a photoreal face lip-synced to Gemini's
// audio. The server keeps the API key and the session websocket; the browser only gets the
// LiveKit room credentials to watch and hear the avatar.
//
//   POST /v1/sessions/token (X-API-KEY)   {mode: 'LITE', avatar_id, ...} → session_token
//   POST /v1/sessions/start (Bearer)      → livekit_url, livekit_client_token, ws_url
//   ws_url: agent.speak {audio: base64 PCM16 24 kHz mono}, agent.speak_end, agent.interrupt,
//           agent.start_listening / agent.stop_listening, session.keep_alive
//   POST /v1/sessions/stop

import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { DroneDetector, HissTrimmer } from './public/js/audio-io.js';
// PCM16 Buffer <-> Int16Array (a Buffer from base64 may sit at an odd offset, so copy)
const toInt16 = (buf) => new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length - (buf.length % 2)));
const toBuffer = (int16) => Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength);

import { SpeechPacer } from './speech-pacing.js';

const API = 'https://api.liveavatar.com';
const SAMPLE_RATE = 24000; // Gemini Live speaks 24 kHz PCM16, which is what LiveAvatar wants
const BYTES_PER_S = SAMPLE_RATE * 2;
const RESUME_OVERLAP_S = 0.4; // a resumed reply restarts a little before the cut, so no word is lost
const MAX_RECONNECTS = 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = 'GET', headers = {}, body, form } = {}) {
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: form ?? (body ? JSON.stringify(body) : undefined),
    });
  } catch (err) {
    throw Object.assign(new Error(`HeyGen ${method} ${path} could not reach ${new URL(API).host}: ${err.cause?.code || err.cause?.message || err.message}. Check the internet connection and start again.`), { status: 502 });
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  if (!res.ok || (json && json.code && json.code !== 100 && json.code !== 1000 && !json.data)) {
    const detail = json?.message || json?.detail?.[0]?.msg || json?.detail || text.slice(0, 200);
    throw new Error(`LiveAvatar ${method} ${path}: HTTP ${res.status} ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  }
  return json?.data ?? json;
}

const summary = (a) => ({
  id: a.id,
  name: a.name,
  previewUrl: a.preview_url ?? null,
  type: a.type ?? null,
  status: a.status ?? null,
  is1080p: Boolean(a.is_1080p),
  expired: Boolean(a.is_expired),
  error: a.error_message || null,
});

/** Public (stock) and the account's own avatars. */
export async function listAvatars(apiKey) {
  const headers = { 'X-API-KEY': apiKey };
  const out = { mine: [], public: [] };
  const mine = await call('/v1/avatars?page=1&page_size=100', { headers }).catch(() => null);
  out.mine = (mine?.results ?? []).map(summary);
  for (let page = 1; page <= 5; page++) {
    const pub = await call(`/v1/avatars/public?page=${page}&page_size=100`, { headers });
    out.public.push(...(pub?.results ?? []).map(summary));
    if (!pub?.next) break;
  }
  return out;
}

export async function getCredits(apiKey) {
  return call('/v1/users/credits', { headers: { 'X-API-KEY': apiKey } });
}

export async function getAvatar(apiKey, id) {
  return summary(await call(`/v1/avatars/${encodeURIComponent(id)}`, { headers: { 'X-API-KEY': apiKey } }));
}

/** A custom avatar from one photo (alpha API; needs a custom-avatar slot on the plan). */
export async function createImageAvatar(apiKey, bytes, mime = 'image/jpeg', resolution = 1080) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mime }), mime === 'image/png' ? 'photo.png' : 'photo.jpg');
  form.append('resolution', String(resolution));
  return summary(await call('/v1-alpha/avatars/image', { method: 'POST', headers: { 'X-API-KEY': apiKey }, form }));
}

export async function renameAvatar(apiKey, id, name) {
  return summary(await call(`/v1/avatars/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'X-API-KEY': apiKey }, body: { name } }));
}

/**
 * One LiveAvatar session, fed with Gemini's audio. `attach(sink)` routes its events
 * (speak started/ended, errors) to the browser connection currently using it, so a
 * Gemini reconnect (GoAway → resume) keeps the same avatar.
 */
export class LiveAvatarBridge {
  /**
   * startMs: audio held back before a reply starts, so the avatar never runs dry while
   * Gemini is still generating (at 320 ms with no cushion, LiveAvatar paused mid-word and
   * clipped the first syllable). chunkMs: size of the following chunks. pacing: the patient's word-finding pauses
   * lengthened before the avatar gets the audio ({ stretch: [lo, hi], maxPauseS }, speech-pacing.js), or null.
   */
  constructor({ apiKey, log = () => {}, startMs = 700, chunkMs = 400, pacing = null }) {
    this.pacer = pacing ? new SpeechPacer(pacing) : null;
    this.trimmer = new HissTrimmer({ sampleRate: SAMPLE_RATE }); // long hisses shortened to 1.2 s, the words after them kept
    this.apiKey = apiKey;
    this.log = log;
    this.startBytes = Math.round((SAMPLE_RATE * 2 * startMs) / 1000);
    this.chunkBytes = Math.round((SAMPLE_RATE * 2 * chunkMs) / 1000);
    this.dropping = false; // the rest of a reply that turned into a steady tone
    this.buffer = [];
    this.buffered = 0;
    this.utterance = null; // event_id of the first chunk of the reply being spoken
    this.queue = [];
    this.ready = false;
    this.closed = false;
    this.sink = null;
    this.trace = null; // timing of the reply being spoken, logged when the avatar finishes it (no content)
    this.spoken = null; // audio of the utterance being spoken, kept so a dropped socket can resume it
    this.hideSpeechEvents = false; // while a resumed reply restarts, the page keeps seeing one reply
    this.reconnects = 0;
  }

  async start({ avatarId, sandbox = false, quality = 'high', maxSeconds } = {}) {
    if (!avatarId) throw new Error('No LiveAvatar avatar is selected for this patient.');
    const token = await call('/v1/sessions/token', {
      method: 'POST',
      headers: { 'X-API-KEY': this.apiKey },
      body: {
        mode: 'LITE',
        avatar_id: avatarId,
        is_sandbox: Boolean(sandbox),
        video_settings: { quality, encoding: 'H264' },
        ...(maxSeconds ? { max_session_duration: maxSeconds } : {}),
      },
    });
    this.sessionId = token.session_id;
    this.sessionToken = token.session_token;
    const s = await call('/v1/sessions/start', { method: 'POST', headers: { Authorization: `Bearer ${token.session_token}` } });
    if (!s.ws_url) throw new Error('LiveAvatar started the session but returned no websocket for audio (LITE mode).');
    this.sessionId = s.session_id ?? this.sessionId;
    this.wsUrl = s.ws_url;
    await this.openSocket(s.ws_url);
    this.keepAlive = setInterval(() => this.send({ type: 'session.keep_alive' }), 60_000);
    this.log(`LiveAvatar session ${this.sessionId} started (avatar ${avatarId}${sandbox ? ', sandbox' : ''})`);
    return {
      sessionId: this.sessionId,
      livekitUrl: s.livekit_url,
      livekitToken: s.livekit_client_token,
      maxSessionDuration: s.max_session_duration ?? null,
      sandbox: Boolean(sandbox),
    };
  }

  /** Resolves once the socket is open; commands wait in a queue until the session reports "connected". */
  openSocket(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error('LiveAvatar websocket did not open within 20 s')), 20_000);
      ws.on('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.on('message', (raw) => {
        if (ws !== this.ws) return;
        let m;
        try {
          m = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (!/^(agent\.(speak_started|speak_ended|speak_interrupted|state_updated)|session\.state_updated|error|warning)$/.test(m.type)) {
          this.seenTypes ??= new Set();
          if (!this.seenTypes.has(m.type)) {
            this.seenTypes.add(m.type);
            this.log(`LiveAvatar event ${m.type}: ${JSON.stringify(m).slice(0, 200)}`);
          }
        }
        if (m.type === 'session.state_updated') {
          this.note(`session ${m.state ?? m.data?.state}`);
          if ((m.state ?? m.data?.state) !== 'connected') this.log(`LiveAvatar session state: ${JSON.stringify(m).slice(0, 300)}`);
          if (m.state === 'connected' || m.data?.state === 'connected') {
            this.ready = true;
            if (!this.everConnected) this.emit({ type: 'session.connected' });
            this.everConnected = true;
            for (const q of this.queue.splice(0)) ws.send(q);
          } else if ((m.state ?? m.data?.state) === 'disconnected') {
            this.sessionOver = true; // HeyGen ended the session (time limit, credits): no reconnect
            this.emit({ type: 'session.disconnected' });
          }
          return;
        }
        if (/^agent\.(speak_started|speak_ended|speak_interrupted|state_updated)$/.test(m.type)) {
          this.note(m.type === 'agent.state_updated' ? `state ${m.new_state ?? m.newState ?? m.data?.state ?? '?'}` : m.type.slice(6));
          if (m.type === 'agent.speak_started' && this.spoken && !this.spoken.startedAt) this.spoken.startedAt = Date.now();
          // LiveAvatar sometimes ends an utterance by itself while the reply is still streaming in;
          // the rest then plays as a new utterance. Keep it one reply for the page.
          if (m.type === 'agent.speak_ended' && this.utterance && !this.hideSpeechEvents) {
            this.note('ended early');
            this.spoken = null;
            this.hideSpeechEventsFor(2000);
          }
          if (this.hideSpeechEvents) {
            // the dead utterance's end and the resumed one's start: one reply for the page
            if (m.type === 'agent.speak_started') this.showSpeechEvents();
            return;
          }
          if (m.type !== 'agent.speak_started' && m.type !== 'agent.state_updated') {
            this.endTrace();
            this.spoken = null;
          }
        }
        if (m.type === 'error' || m.type === 'warning') {
          this.note(`${m.type} ${m.error?.type ?? m.warning?.type ?? ''}`.trim());
          this.log(`LiveAvatar ${m.type}: ${JSON.stringify(m.error ?? m.warning ?? m).slice(0, 300)}`);
        }
        if (/^agent\.(speak_started|speak_ended|speak_interrupted|state_updated)$/.test(m.type) || m.type === 'error' || m.type === 'warning') this.emit(m);
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        if (ws === this.ws && !this.reconnecting) this.emit({ type: 'error', error: { message: err.message } });
        reject(err);
      });
      ws.on('close', (code, reason) => {
        if (ws !== this.ws) return;
        this.ready = false;
        if (this.closed) return;
        this.note(`socket closed ${code} ${reason.toString().slice(0, 120)}`.trim());
        this.endTrace();
        this.log(`LiveAvatar websocket closed: ${code} ${reason.toString().slice(0, 200) || '-'}`);
        if (this.sessionOver || !this.everConnected) this.emit({ type: 'session.disconnected' });
        else this.reconnect(code);
      });
    });
  }

  attach(sink) {
    this.sink = sink;
  }

  emit(event) {
    this.sink?.(event);
  }

  send(message) {
    if (this.closed) return;
    const text = JSON.stringify({ event_id: randomUUID(), ...message });
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(text);
    else this.queue.push(text);
    return JSON.parse(text).event_id;
  }

  /** Feed one Gemini Live server message (already parsed). */
  onModelMessage(msg) {
    const sc = msg.serverContent ?? msg.server_content;
    if (!sc) return;
    if (sc.interrupted) {
      this.note('Gemini interrupted');
      this.dropping = false;
      this.drone = null;
      this.pacer?.reset();
      this.trimmer.reset();
      return this.interrupt();
    }
    for (const part of sc.modelTurn?.parts ?? sc.model_turn?.parts ?? []) {
      const d = part.inlineData ?? part.inline_data;
      if (!d?.data || !/^audio\//.test(d.mimeType ?? d.mime_type ?? '')) continue;
      const rate = Number(/rate=(\d+)/.exec(d.mimeType ?? d.mime_type)?.[1]) || SAMPLE_RATE;
      if (rate !== SAMPLE_RATE && !this.warnedRate) {
        this.warnedRate = true;
        this.log(`Gemini audio is ${rate} Hz; LiveAvatar expects ${SAMPLE_RATE} Hz`);
      }
      const bytes = Buffer.from(d.data, 'base64');
      if (this.trace?.endSent && !this.utterance) this.endTrace();
      this.trace ??= { t0: Date.now(), inSec: 0, sentSec: 0, sends: 0, minLead: Infinity, notes: [] };
      this.trace.inSec += bytes.length / (SAMPLE_RATE * 2);
      this.trace.lastIn = Date.now();
      if (this.dropping) continue;
      // Gemini sometimes sends a steady "aaah" instead of the words in its transcript
      this.drone ??= new DroneDetector({ sampleRate: SAMPLE_RATE, hissSeconds: Infinity }); // long hisses are trimmed below, not cut
      if (this.drone.push(new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length - (bytes.length % 2))))) {
        this.dropping = true;
        this.interrupt();
        this.emit({ type: 'drone_cut', sound: this.drone.kind });
        this.log(`dropped a reply that turned into a steady ${this.drone.kind === 'hiss' ? 'hiss (over 6 s)' : 'tone'}`);
        continue;
      }
      const trimmed = toBuffer(this.trimmer.push(toInt16(bytes)));
      this.take(this.pacer ? this.pacer.push(trimmed) : trimmed);
      if (this.buffered >= (this.utterance ? this.chunkBytes : this.startBytes)) this.flush(false);
    }
    if (sc.turnComplete || sc.turn_complete || sc.generationComplete || sc.generation_complete) {
      const tail = toBuffer(this.trimmer.end());
      if (this.pacer) { const rest = Buffer.concat([this.pacer.push(tail), this.pacer.end()]); if (!this.dropping) this.take(rest); }
      else if (!this.dropping) this.take(tail);
      if (!this.dropping) this.flush(true);
      this.dropping = false;
      this.drone = null;
    }
  }

  take(bytes) {
    if (!bytes.length) return;
    this.buffer.push(bytes);
    this.buffered += bytes.length;
  }

  flush(end) {
    const audio = this.buffered ? Buffer.concat(this.buffer).toString('base64') : null;
    const seconds = this.buffered / (SAMPLE_RATE * 2);
    this.buffer = [];
    this.buffered = 0;
    if (!audio && !(end && this.utterance)) return;
    const tr = this.trace;
    if (tr && audio) {
      // lead: audio the avatar still had queued when this chunk went out (below 0 = it ran dry)
      const now = Date.now();
      if (tr.firstSend) tr.minLead = Math.min(tr.minLead, tr.sentSec - (now - tr.firstSend) / 1000);
      tr.firstSend ??= now;
      tr.sentSec += seconds;
      tr.sends++;
    }
    if (end && tr) {
      tr.endSent = true;
      this.note('speak_end sent');
    }
    if (!this.utterance || !this.spoken) this.spoken = { chunks: [], seconds: 0, startedAt: null, sealed: false };
    const id = this.send(end ? { type: 'agent.speak_end', ...(audio ? { audio } : {}) } : { type: 'agent.speak', audio });
    if (audio) {
      this.spoken.chunks.push(Buffer.from(audio, 'base64'));
      this.spoken.seconds += seconds;
    }
    if (!end) this.utterance ??= id;
    else {
      this.utterance = null;
      this.spoken.sealed = true;
    }
  }

  interrupt() {
    this.buffer = [];
    this.buffered = 0;
    if (this.utterance) {
      this.note('interrupt sent');
      this.send({ type: 'agent.interrupt' });
    }
    this.utterance = null;
    this.spoken = null;
    this.showSpeechEvents();
  }

  /** Hide the avatar's speak/state events until the reply restarts; if it does not within `ms`, tell the page it ended. */
  hideSpeechEventsFor(ms) {
    this.hideSpeechEvents = true;
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      if (!this.hideSpeechEvents) return;
      this.hideSpeechEvents = false;
      this.emit({ type: 'agent.speak_ended' });
    }, ms);
  }

  showSpeechEvents() {
    this.hideSpeechEvents = false;
    clearTimeout(this.hideTimer);
  }

  /**
   * LiveAvatar sometimes drops the websocket in the middle of a reply (close 1006, no reason;
   * seen on counting replies in particular, at random points). The session itself survives:
   * reopening the same ws_url reconnects within ~0.5 s. The reply that was cut is resent from
   * a little before where the avatar had got to, and the page sees one uninterrupted reply.
   */
  async reconnect(code) {
    if (this.closed || this.reconnecting) return;
    if (++this.reconnects > MAX_RECONNECTS) {
      this.log('LiveAvatar dropped the websocket too often; giving up');
      return this.emit({ type: 'session.disconnected' });
    }
    this.reconnecting = true;
    this.queue = []; // meant for the dead socket; its utterance died with it
    const cut = this.spoken;
    this.spoken = null;
    this.utterance = null;
    let resumedFrom = null;
    if (cut?.chunks.length) {
      const heard = cut.startedAt ? (Date.now() - cut.startedAt) / 1000 : 0;
      resumedFrom = Math.max(0, heard - RESUME_OVERLAP_S);
      const rest = Buffer.concat(cut.chunks).subarray(Math.round(resumedFrom * SAMPLE_RATE) * 2);
      if (rest.length) {
        // only a reply the page already saw start is kept as one; otherwise its (re)start must reach the page
        if (cut.startedAt) this.hideSpeechEventsFor(6000);
        this.spoken = { chunks: [], seconds: 0, startedAt: null, sealed: false };
        // queued now, sent first once the new socket is connected (before any newer Gemini audio)
        for (let off = 0; off < rest.length; off += 2 * BYTES_PER_S) {
          const piece = rest.subarray(off, off + 2 * BYTES_PER_S);
          const id = this.send({ type: 'agent.speak', audio: piece.toString('base64') });
          this.utterance ??= id;
          this.spoken.chunks.push(piece);
          this.spoken.seconds += piece.length / BYTES_PER_S;
        }
        if (cut.sealed) {
          this.send({ type: 'agent.speak_end' });
          this.utterance = null;
          this.spoken.sealed = true;
        }
      } else resumedFrom = null;
    }
    for (let attempt = 1; attempt <= 3 && !this.closed && !this.ready; attempt++) {
      try {
        await this.openSocket(this.wsUrl);
        for (let i = 0; i < 25 && !this.ready && !this.closed; i++) await sleep(200);
      } catch (err) {
        this.log(`LiveAvatar reconnect ${attempt} failed: ${err.message}`);
        await sleep(500 * attempt);
      }
    }
    this.reconnecting = false;
    if (this.closed) return;
    if (!this.ready) {
      this.showSpeechEvents();
      this.log('LiveAvatar websocket could not be reopened');
      return this.emit({ type: 'session.disconnected' });
    }
    this.log(`LiveAvatar websocket reopened after close ${code}${resumedFrom != null ? `; resumed the reply from ${resumedFrom.toFixed(1)} s` : ''}`);
    this.emit({ type: 'reconnected', resumedFrom });
  }

  /** The rest of this reply is Gemini's disclaimer (disclaimer-guard.js): drop what has not gone to HeyGen yet; speak_end follows as usual. */
  cutRest() {
    this.buffer = [];
    this.buffered = 0;
    this.pacer?.reset();
    this.note('disclaimer cut');
  }

  listening(on) {
    this.note(on ? 'start_listening sent' : 'stop_listening sent');
    this.send({ type: on ? 'agent.start_listening' : 'agent.stop_listening' });
  }

  note(label) {
    const tr = this.trace;
    if (tr && tr.notes.length < 40) tr.notes.push(`${label} +${((Date.now() - tr.t0) / 1000).toFixed(1)}s`);
  }

  endTrace() {
    const tr = this.trace;
    this.trace = null;
    if (!tr) return;
    const lead = Number.isFinite(tr.minLead) ? `, lowest lead ${tr.minLead.toFixed(2)} s` : '';
    this.log(`reply timing: ${tr.inSec.toFixed(1)} s of audio from Gemini over ${((tr.lastIn - tr.t0) / 1000).toFixed(1)} s; ${tr.sentSec.toFixed(1)} s sent in ${tr.sends} chunks${lead}; ${tr.notes.join(', ')}`);
  }

  async stop(reason = 'USER_CLOSED') {
    if (this.closed) return;
    this.closed = true;
    this.endTrace();
    clearTimeout(this.hideTimer);
    clearInterval(this.keepAlive);
    try {
      this.ws?.close();
    } catch {}
    if (this.sessionId) {
      await call('/v1/sessions/stop', { method: 'POST', headers: { 'X-API-KEY': this.apiKey }, body: { session_id: this.sessionId, reason } }).catch((err) => this.log(`stop: ${err.message}`));
      this.log(`LiveAvatar session ${this.sessionId} stopped`);
    }
  }
}
