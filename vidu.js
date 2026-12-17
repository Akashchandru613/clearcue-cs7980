// Vidu S2-Avatar, Component Edition (platform.vidu.com/vidu-stream/doc/s2-avatar/component):
// Gemini Live stays the patient's brain and voice, and Vidu renders a photoreal character from
// one image, lip-synced to Gemini's audio. Same role as HeyGen's LITE mode (liveavatar.js), and
// the same interface, so the /live relay feeds either one.
//
//   POST /live/s_avatar/component (Token)  {model, image_uri, managed_rtc: {provider}, action}
//        → live.id, client_secret, managed_rtc {provider, app_id, channel_id, user_id, token}
//   WS   /live/v1/external-lives/{live_id}/stream (Authorization header, server side)
//        text frames: 1 conn_init → 2 conn_init_ack; 9 input_transcription (drives motion);
//        10 output_transcription; 7 audio_interrupted; 5 call_hangup; 6 force_hangup; 103 error
//        binary frames: raw PCM s16le, 24 kHz mono (Gemini's own format), 20 or 100 ms each
//
// Vidu pushes the character's video and voice into an RTC channel it manages; the page joins
// that channel with the returned credentials (Aliyun ARTC by default) and only watches.
// Unlike HeyGen, Vidu reports no "speaking" events, so this bridge estimates them from the
// audio it has sent (startDelayMs, measured per session and adjustable in the Developer tab).

import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { DroneDetector, HissTrimmer } from './public/js/audio-io.js';
import { TiredVoice } from './public/js/voice-fx.js';
// PCM16 Buffer <-> Int16Array (a Buffer from base64 may sit at an odd offset, so copy)
const toInt16 = (buf) => new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length - (buf.length % 2)));
const toBuffer = (int16) => Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength);

import { SpeechPacer } from './speech-pacing.js';
import { findObject, objectHandling } from './public/js/profiles.js';

const SAMPLE_RATE = 24000;
const BYTES_PER_S = SAMPLE_RATE * 2;
const FRAME_BYTES = 4800; // 100 ms, Vidu's recommended frame size
const INIT_RETRY_MS = 2500; // NOT_READY: retry conn_init on the same socket
const INIT_TIMEOUT_MS = 90_000;
// Vidu ends a session ~18 s after its control socket drops (close_reason client_reconnect_timeout),
// so a dropped socket is reopened at once, a few times, well inside that window.
const RECONNECT_ATTEMPTS = 4;
const RECONNECT_WAIT_MS = 3000; // per attempt: for the socket to open and conn_init_ack to arrive
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const VIDU_MODELS = ['vidu-s2', 'vidu-s1'];
export const VIDU_RTC_PROVIDERS = ['artc']; // the page has the Aliyun Web SDK wiring; trtc / agora / volcengine would need theirs

// What each 0–9 code looks like, sent to Vidu as a motion instruction (type 9) when a reply starts.
const EMOTION_TEXT = {
  0: 'calm, neutral face',
  1: 'uncomfortable, slight wince',
  2: 'small, brief, shy smile', // only after a compliment from the student (the mood rule in profiles.js)
  3: 'pained expression, brow tight',
  4: 'sad face, eyes glistening, gaze lowered',
  5: 'annoyed, tight lips',
  6: 'frustrated while searching for a word, brow furrowed',
  7: 'thinking, eyes up and to the side',
  8: 'apologetic grimace',
  9: 'close to tears, frustrated',
};
const MOTION_TEXT = {
  1: 'tilts head, confused',
  2: 'firm nod yes',
  3: 'small agreeing nod',
  4: 'slow listening nod',
  5: 'small acknowledging nod',
  6: 'shakes head no',
  7: 'frustrated head shake',
  8: 'a frustrated sigh, shoulders drop', // no hand motion: near the objects on the table it made Vidu invent things
  9: 'struggles to get a word out, mouth working',
};

export function codesToInstruction(emotionCode, motionCode) {
  const parts = [EMOTION_TEXT[emotionCode], MOTION_TEXT[motionCode]].filter(Boolean);
  return parts.join(', ');
}

/**
 * The patient's standing motion style (sent once, type 97). Motor only: a version that also said
 * "recovering from a stroke" made her face cry through every movement on the bench.
 */
export function motorStyle({ hand = 'left' } = {}) {
  const other = hand === 'left' ? 'right' : 'left';
  return `Her movements are slow, small and careful. Her ${hand} hand trembles slightly whenever she moves it or holds something. Her ${other} arm rests weak and still on the table. The things on the table stay where they are unless she picks one up.`;
}

// How long each hand action is given before the next one may start (after its last motion text), ms.
// Vidu starts a described movement ~4 s after the text and the bench's grasp-and-lift took ~2 s more.
export const MOTION_MS = { pick_up: 6500, hand_over: 6500, take_one: 6500, put_down: 5000, point_at: 3500, look_at: 16000 };
// look_at (the naming task's picture card, asked for by the page, never by Gemini): she leans forward a little and
// looks at the picture on the card for about four seconds, without touching it, then sits back. Picking the card
// up (2 Dec) went wrong: once she froze holding it while Vidu drew a second card on its spot. Vidu starts 4-10 s
// after the text, so the reset after the lean comes at ~16 s (after her reply, if she is naming it by then); the
// page watches her head in the video (table-card.js) and has her name the picture once she has looked

// Vidu plays a described movement as a clip and then returns her to her resting pose, the object back on the
// table: in the app rehearsal (23 Nov) she lifted the cup ~6 s after the text and was at rest again by ~9 s.
// A put-down sent after that made her grab the cup again and move it, and Vidu redrew the original as well
// (two cups). So a put-down only moves her hand while she is still holding it.
export const HOLD_MS = 7000;

// When she goes back to the starting picture's pose after a hand action (after the first motion text, ms): Vidu
// has the movement and its put-back done by ~9-14 s (bench); see playMotion. 0 = never.
export const RESET_AFTER_MS = 13000;

/**
 * A hand action as Vidu motion text: [[label, text, atMs], ...] (atMs: when to send it after the first).
 * What made Vidu really reach for, grasp and lift the object in the picture on the bench (3 of 3 cycles,
 * against 0 of 3 with a reference image): one plain description of the patient's own movement of that
 * object, where it stands, and that the rest of the table stays put. Added from the bench's misses: the
 * elbow stays on the table (she lifted the cup to shoulder height), and the object goes back on its own
 * spot between its neighbours (put down elsewhere, it landed on the stethoscope, or the picture's own copy
 * reappeared beside it). staged: the reach as three sub-movements a few seconds apart, the stop-start
 * reaching of a patient after a stroke (not yet the default: unconfirmed on Vidu).
 *
 * Per object (23 Nov, after a pen "appeared from nowhere" in her hand while the cup and the clipboard came
 * out right): how this kind of object is held (objectHandling: pinch a pen, wrap the hand round a cup or a
 * bottle, grip a clipboard by its edge, lift a stethoscope by its tubing); which side of her it is on, so
 * her good hand reaches across her body for things on her weak side; what it lies on or under ("lifts the
 * pen off the clipboard"), and that the object she lifts is that same one, leaving its place empty.
 * take_one: one tissue out of the tissue box, one pen out of the pen holder; the container stays put.
 */
export function objectMotion(action, o, { hand = 'left', holding = false, staged = false } = {}) {
  const name = o.name;
  const desc = o.description || `the ${name}`;
  const where = o.where ? o.where.replace(/^on the table,?\s*/, '').replace(/\byour\b/g, 'her').replace(/\byou\b/g, 'her') : '';
  const at = where ? `, ${where}` : '';
  const other = hand === 'left' ? 'right' : 'left';
  const { grasp, contains } = objectHandling(o);
  // her side of the table (the page's placeOf; else read from the description of where it is)
  const side = o.side ?? (/\bright\b/.test(where) ? 'right' : /\bleft\b/.test(where) ? 'left' : 'front');
  const weakSide = /right/.test(side) ? hand === 'left' : /left/.test(side) ? hand === 'right' : false;
  // the far end of her weak side: on the bench (23 Nov) a small lean did not reach it and Vidu put a tissue in
  // her hand instead, so she leans far over. She does not drag it closer: an object moved to a new place is
  // what made Vidu redraw the original on its old spot (two bottles)
  const farWeak = weakSide && /far/.test(side);
  const reach = farWeak
    ? `she leans far over toward her ${other}, stretching her trembling ${hand} arm all the way across her body, her weak ${other} arm staying still on the table,`
    : weakSide
      ? `she leans a little toward her ${other} and reaches across her body with her trembling ${hand} hand, her weak ${other} arm staying still on the table,`
      : side === 'front'
        ? `she reaches forward with her trembling ${hand} hand`
        : `she reaches out to her ${hand} with her trembling ${hand} hand`;
  const closer = ' Then';
  const off = o.on ? `off ${o.on}` : o.under ? `out from under ${o.under}` : 'off the table';
  const was = o.on ? `lying on ${o.on}` : o.under ? `under ${o.under}` : 'on the table';
  const same = `It is the same ${name} that was ${was}${o.on ? `; ${o.on} stays where it is, now without it` : ''}.`;
  const still = 'Everything else on the table stays exactly where it is.';
  // Vidu keeps the starting picture in mind, and a spot left empty is where it repaints the object (a cup in her
  // hand and one on the table; a bottle set down nearby and the original back on its spot). So she lifts it
  // straight up and keeps it right above its own spot, then lowers it straight back onto that spot.
  // something lying under another thing (a brochure under the folder's edge) cannot go straight up through it:
  // it slides out first and slides back under on the way down, the thing on top staying put
  const lift = (what = 'it') => o.under
    ? `slides ${what} slowly out from under ${o.under}, which stays where it is, then lifts it only a few centimetres, just in front of its spot, and holds it there unsteadily, her hand trembling.`
    : `lifts ${what} straight up ${off}, only a few centimetres, keeping it right above the spot where it stood, and holds it there unsteadily, her hand trembling.`;
  const back = o.under
    ? ` She holds it there for a moment, then slowly lowers it to the table and slides it back under ${o.under}, onto exactly the same spot it came from, lets go and rests her hand next to it.`
    : ` She holds it there for a moment, then slowly lowers it straight back down onto exactly the same spot it came from${o.on ? `, on ${o.on}` : ''}, lets go and rests her hand next to it.`;
  if (action === 'put_down') {
    const back = weakSide ? `reaches back across her body and ` : '';
    const put = `Slowly, keeping her elbow on the table, she ${back}sets the ${name} in her trembling ${hand} hand back down ${o.on ? `on ${o.on}` : 'on the table'}, on the same spot where it was${at}, lets go of it carefully and rests her hand. ${still}`;
    return staged ? [['put', put, 0], ['rest', `She rests her ${hand} hand on the table next to the ${name}.`, 3000]] : [['put', put, 0]];
  }
  if (action === 'point_at') return [['point', `Slowly she raises her trembling ${hand} hand and points at ${desc} on the table${at}, without touching it. ${still}`, 0]];
  if (action === 'look_at') {
    // the naming task's picture card: she leans in and looks at the picture on it, and does not touch it
    return [['look_at', `Slowly she leans forward a little over the table and lowers her eyes to ${desc} standing on the table${at}, and looks closely at the picture on it for about four seconds, concentrating, her brow slightly furrowed. Her hands stay resting on the table and she does not touch the card. Then she slowly sits back up and looks at the person across the table again. ${still}`, 0]];
  }
  if (action === 'take_one') {
    const item = contains ?? 'one';
    // a tissue box shows its next tissue at the top once one is pulled out, so a tissue Vidu redraws there is right
    const pull = item === 'tissue'
      ? `her shaking fingers pinch the tissue sticking up out of the top of the ${name} and pull it up and out, the next tissue showing at the top in its place,`
      : `her shaking fingers pull one ${item} up and out of the ${name}, the others staying in it,`;
    return [['take_one', `Slowly ${reach} to the ${name} on the table${at}.${closer} ${pull} and she holds the ${item} a little above the table, her hand trembling, then lays the ${item} on the table in front of her. The ${name} itself stays on the table, on its own spot. ${still}`, 0]];
  }
  if (action === 'hand_over') {
    return [['hand_over', holding
      ? `Slowly, with her trembling ${hand} hand, she holds the ${name} out toward the person sitting across the table from her, her hand shaking slightly. ${still}`
      : `Slowly ${reach} to ${desc} on the table${at}.${closer} she ${grasp}, lifts it ${off} a little and holds it out toward the person sitting across the table from her, her hand shaking slightly.${back} ${same} ${still}`, 0]];
  }
  if (staged) {
    return [
      ['reach', `Slowly ${reach} toward the ${name} on the table${at}, then stops halfway for a moment, unsure.`, 0],
      ['grasp', `Her shaking fingers slowly take hold of the ${name}: she ${grasp}. Her elbow stays on the table.`, 2500],
      ['lift', `Keeping her elbow on the table, she ${lift(`the ${name}`)}${back} ${same}`, 5000],
    ];
  }
  return [['pick_up', `Slowly and carefully, ${reach} to ${desc} on the table${at}, pauses for a moment.${closer} she ${grasp}. Keeping her elbow on the table, she ${lift()}${back} ${same} ${still}`, 0]];
}

// host is api.vidu.com or api.vidu.cn; tests pass a full http:// origin for a local mock
const httpOrigin = (host) => (/^https?:\/\//.test(host) ? host : `https://${host}`);
const wsOrigin = (host) => httpOrigin(host).replace(/^http/, 'ws');

export async function call(host, apiKey, path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`${httpOrigin(host)}${path}`, {
      method,
      headers: { Authorization: `Token ${apiKey}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    // "fetch failed" alone says nothing: say which request and why (DNS, reset, timeout, TLS)
    throw Object.assign(new Error(`Vidu ${method} ${path} could not reach ${host}: ${err.cause?.code || err.cause?.message || err.message}. Check the internet connection and start again.`), { status: 502 });
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  if (!res.ok) {
    const detail = json?.message || json?.reason || json?.error?.message || text.slice(0, 200);
    const hint = res.status === 401 || res.status === 403 ? ' (check VIDU_API_KEY and that VIDU_HOST matches its region)' : res.status === 429 ? ' (concurrency limit)' : '';
    throw Object.assign(new Error(`Vidu ${method} ${path}: HTTP ${res.status} ${detail}${hint}${json?.trace_id ? ` [trace ${json.trace_id}]` : ''}`), { status: res.status === 400 ? 400 : 502 });
  }
  return json;
}

/** A session's status and cost so far (credits_cost, billed_seconds). */
export async function getLive(host, apiKey, liveId) {
  return (await call(host, apiKey, `/live/v1/lives/${encodeURIComponent(liveId)}`))?.live ?? null;
}

/** A recorded session's video (sessions started with record: true), once Vidu has it ready: its response as sent. */
export async function getRecording(host, apiKey, liveId) {
  return call(host, apiKey, `/live/v1/lives/${encodeURIComponent(liveId)}/recording`);
}

export class ViduBridge {
  /**
   * startMs: audio gathered before a reply's first frame goes out; chunkMs: frame size after that.
   * startDelayMs: estimated time from the first audio sent to the character starting to speak
   * (Vidu sends no speaking events). pacing: lengthen the patient's pauses (speech-pacing.js).
   * sendStudentText: the student's words as type 9, so Vidu can match actions ("pick up the cup").
   * sendCodes: the 0–9 emotion and motion codes as a short type 9 instruction.
   */
  constructor({ apiKey, host = 'api.vidu.com', log = () => {}, pacing = null, startMs = 300, chunkMs = 100, startDelayMs = 1000, sendStudentText = true, sendCodes = true, initRetryMs = INIT_RETRY_MS, onCut = null, objects = [], objectMode = 'motion', hand = 'left', stagedMotion = false, style = null, motionTimeScale = 1, holdMs = HOLD_MS, resetAfterMs = RESET_AFTER_MS, tiredVoice = 0 }) {
    // objectMode 'text' (the old words-only mode) is now the motion description
    objectMode = objectMode === 'reference' ? 'reference' : 'motion';
    Object.assign(this, { apiKey, host, log, startDelayMs, sendStudentText, sendCodes, initRetryMs, onCut, objectMode, hand: hand === 'right' ? 'right' : 'left', stagedMotion: Boolean(stagedMotion), style, motionTimeScale, holdMs, resetAfterMs });
    // the objects really on the table ({ name, description, where, crop }), and the one in her hand
    this.objects = new Map(objects.map((o) => [o.name, o]));
    this.held = null; // { name, imageId }
    this.opSeq = 0;
    this.raw = []; // this reply's audio as Gemini sent it, kept so a reply that gets cut can be saved and checked
    this.rawText = '';
    this.cut = null;
    this.pacer = pacing ? new SpeechPacer(pacing) : null;
    this.trimmer = new HissTrimmer({ sampleRate: SAMPLE_RATE }); // long hisses shortened to 1.2 s, the words after them kept
    // a tired voice: slower, lower, softer, less crisp (voice-fx.js); Vidu lip-syncs to it
    this.voiceFx = tiredVoice > 0 ? new TiredVoice({ strength: tiredVoice, sampleRate: SAMPLE_RATE }) : null;
    this.startBytes = Math.round((BYTES_PER_S * startMs) / 1000);
    this.chunkBytes = Math.max(FRAME_BYTES, Math.round((BYTES_PER_S * chunkMs) / 1000 / FRAME_BYTES) * FRAME_BYTES);
    this.seq = 0;
    this.ready = false;
    this.closed = false;
    this.sink = null;
    this.buffer = [];
    this.buffered = 0;
    this.pendingFrames = []; // audio and text that arrived before conn_init_ack
    this.reply = null; // { t0, firstSentAt, sentSec, frames, started, ended, startTimer, endTimer, notes }
    this.dropping = false;
    this.studentText = '';
  }

  /**
   * actions: Vidu's runtime action matching on the type 9 text, against its default library or, with
   * actionLibraryId, our own one. record: Vidu keeps a recording of the session (see getRecording).
   */
  async start({ imageUri, model = 'vidu-s2', provider = 'artc', actions = true, actionLibraryId = null, record = false } = {}) {
    if (!imageUri) throw Object.assign(new Error('No image for the Vidu character.'), { status: 400 });
    const created = await call(this.host, this.apiKey, '/live/s_avatar/component', {
      method: 'POST',
      body: {
        model: VIDU_MODELS.includes(model) ? model : 'vidu-s2',
        image_uri: imageUri,
        managed_rtc: { provider: VIDU_RTC_PROVIDERS.includes(provider) ? provider : 'artc', ...(record ? { enable_recording: true } : {}) },
        action: { enabled: Boolean(actions), ...(actions && actionLibraryId ? { library_id: String(actionLibraryId) } : {}) },
      },
    });
    const live = created?.live ?? {};
    const rtc = created?.managed_rtc;
    if (!live.id || !rtc?.token) throw new Error('Vidu created the session but returned no RTC channel to watch it on.');
    this.liveId = String(live.id);
    this.model = model;
    this.connId = randomUUID();
    this.log(`Vidu session ${this.liveId} created (${model}, ${rtc.provider}, actions ${actions ? 'on' : 'off'}, trace ${live.trace_id ?? '-'})`);
    this.openSocket(); // conn_init is retried until the renderer is ready; the page joins RTC meanwhile
    return {
      sessionId: this.liveId,
      provider: rtc.provider,
      rtc: { appId: rtc.app_id, channelId: rtc.channel_id, userId: rtc.user_id, token: rtc.token, expiresAt: rtc.token_expire_at ?? null },
    };
  }

  openSocket() {
    const url = `${wsOrigin(this.host)}/live/v1/external-lives/${encodeURIComponent(this.liveId)}/stream?conn_id=${encodeURIComponent(this.connId)}`;
    const ws = new WebSocket(url, { headers: { Authorization: `Token ${this.apiKey}` }, handshakeTimeout: 15_000, maxPayload: 16 * 1024 * 1024 });
    this.ws = ws;
    this.initDeadline = Date.now() + INIT_TIMEOUT_MS;
    ws.on('open', () => this.signal(1, { conn_init: { version: 1 } }, true));
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      let m;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (m.type === 2) {
        const ack = m.payload?.conn_init_ack ?? {};
        if (ack.success) {
          this.ready = true;
          this.readyAt = Date.now();
          if (!this.everReady) {
            this.everReady = true;
            this.log(`Vidu character ready (conn_init_ack)`);
            this.emit({ type: 'session.connected' });
            if (this.style) this.motionStyle(this.style);
          }
          for (const f of this.pendingFrames.splice(0)) ws.send(f.data, { binary: f.binary });
          this.armReply(); // a reply that waited for the character starts its timing now
        } else if (ack.error_code === 'NOT_READY' && Date.now() < this.initDeadline && !this.closed) {
          if (this.reconnecting) this.log('Vidu answered NOT_READY to the reconnect; retrying conn_init');
          clearTimeout(this.initTimer);
          this.initTimer = setTimeout(() => this.signal(1, { conn_init: { version: 1 } }, true), this.initRetryMs);
        } else if (this.reconnecting) {
          this.log(`Vidu refused the reconnect: ${ack.error_code || '?'} ${ack.error_msg || ''}`);
          if (ack.error_code === 'LIVE_ENDED') this.sessionOver = true; // nothing left to reconnect to
          try { ws.close(); } catch {}
        } else {
          this.log(`Vidu conn_init failed: ${ack.error_code || '?'} ${ack.error_msg || ''}`);
          this.emit({ type: 'error', error: { type: ack.error_code || 'conn_init_failed', message: `Vidu could not start the character (${ack.error_code || 'unknown'}${ack.error_msg ? `: ${ack.error_msg}` : ''})` } });
          this.emit({ type: 'session.disconnected' });
        }
        return;
      }
      if (m.type === 6) {
        this.log(`Vidu ended the session: ${m.payload?.hangup?.hangup_reason ?? '?'}`);
        this.sessionOver = true;
        this.emit({ type: 'session.disconnected', reason: m.payload?.hangup?.hangup_reason ?? null });
        return;
      }
      if (m.type === 12) {
        const ack = m.payload?.prompt_operation_ack ?? {};
        if (ack.success) this.log('Vidu took the object change (prompt_operation)');
        else {
          this.log(`Vidu refused the object change: ${ack.error_code || '?'} ${ack.error_msg || ''}`);
          this.emit({ type: 'warning', warning: { type: ack.error_code || 'prompt_operation', message: `Vidu could not show the object (${ack.error_code || 'error'})` } });
        }
        return;
      }
      if (m.type === 103) {
        const e = m.payload?.error ?? {};
        this.log(`Vidu error (${e.source ?? '?'}): ${e.code ?? ''} ${e.message ?? ''}`);
        this.emit({ type: 'warning', warning: { type: e.code ?? 'error', message: e.message ?? '' } });
        return;
      }
      if (m.type === 104) {
        // a change has reached the picture (seen for prompt_operation: 6-12 s after the ack)
        const source = m.payload?.msg?.source ?? '?';
        const sent = this.sentAt?.get(m.seq_id);
        this.log(`Vidu applied ${source} (seq ${m.seq_id}${sent ? `, ${((Date.now() - sent) / 1000).toFixed(1)} s after sending` : ''})${m.payload?.msg?.success === false ? ' UNSUCCESSFULLY' : ''}`);
        this.emit({ type: 'vidu.applied', source, seq: m.seq_id, success: m.payload?.msg?.success !== false });
        return;
      }
      this.seenTypes ??= new Set();
      if (!this.seenTypes.has(m.type)) {
        this.seenTypes.add(m.type);
        this.log(`Vidu message type ${m.type}: ${JSON.stringify(m).slice(0, 200)}`);
      }
    });
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        this.log(`Vidu websocket refused: HTTP ${res.statusCode} ${body.slice(0, 200)}`);
        if (this.reconnecting) return; // the reconnect loop tries again
        this.emit({ type: 'error', error: { type: 'ws_refused', message: `Vidu refused the connection (HTTP ${res.statusCode})` } });
        this.emit({ type: 'session.disconnected' });
      });
    });
    ws.on('error', (err) => this.log(`Vidu websocket error: ${err.message}`));
    ws.on('close', (code, reason) => {
      if (ws !== this.ws) return;
      this.ready = false;
      clearTimeout(this.initTimer);
      if (this.closed) return;
      this.log(`Vidu websocket closed: ${code} ${reason.toString().slice(0, 200) || '-'}${this.reconnecting ? ' (reconnect attempt)' : ''}`);
      if (this.reconnecting) return;
      if (this.sessionOver || !this.everReady) {
        this.finishReply('socket closed');
        return this.emit({ type: 'session.disconnected' });
      }
      this.reconnect(code);
    });
  }

  /**
   * The control socket dropped while the session was live. Reopen it on the same live session and
   * send conn_init again; audio that arrives meanwhile waits in pendingFrames and goes out once the
   * character is ready, so the reply continues (the part sent into the dead socket may be lost).
   */
  async reconnect(code) {
    this.reconnecting = true;
    this.reconnects = (this.reconnects ?? 0) + 1;
    const t0 = Date.now();
    this.note(`socket dropped (${code})`);
    for (let attempt = 1; attempt <= RECONNECT_ATTEMPTS && !this.closed && !this.ready && !this.sessionOver; attempt++) {
      await sleep(attempt === 1 ? 200 : 800);
      if (this.closed) break;
      this.openSocket();
      for (let waited = 0; waited < RECONNECT_WAIT_MS && !this.ready && !this.closed && !this.sessionOver; waited += 100) await sleep(100);
      if (!this.ready && !this.sessionOver) {
        this.log(`Vidu reconnect attempt ${attempt} did not get the character back`);
        try { this.ws?.close(); } catch {}
      }
    }
    this.reconnecting = false;
    if (this.closed) return;
    if (!this.ready) {
      this.log(`Vidu websocket could not be reopened (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
      this.finishReply('socket closed');
      return this.emit({ type: 'session.disconnected', reason: 'connection lost' });
    }
    this.log(`Vidu websocket reopened after close ${code} in ${((Date.now() - t0) / 1000).toFixed(1)} s (reconnect ${this.reconnects})`);
    this.emit({ type: 'reconnected' });
  }

  attach(sink) {
    this.sink = sink;
  }

  emit(event) {
    this.sink?.(event);
  }

  /** A JSON signal; before conn_init_ack only types 1, 5, 9 and 10 are processed, so others wait. */
  signal(type, payload = {}, immediate = false) {
    if (this.closed && type !== 5) return null;
    const seq = ++this.seq;
    const data = JSON.stringify({ type, live_id: this.liveId, conn_id: this.connId, seq_id: seq, payload });
    if ((this.ready || immediate) && this.ws?.readyState === WebSocket.OPEN) this.ws.send(data);
    else this.pendingFrames.push({ data, binary: false });
    if (type === 11) (this.sentAt ??= new Map()).set(seq, Date.now());
    return seq;
  }

  /** The character's standing motion style (type 97, session_update.action_description). */
  motionStyle(description) {
    const d = String(description ?? '').trim();
    if (d) this.signal(97, { session_update: { action_description: d } });
  }

  /** Back to the starting picture: closed mouth, idle pose, the table as in the image (type 15). */
  resetPose() {
    this.signal(15, {});
  }

  text(type, content) {
    const c = String(content ?? '').trim();
    if (!c) return;
    this.signal(type, { text_msg: { msg_id: randomUUID(), content: c, timestamp: Date.now() } });
  }

  sendAudio(bytes) {
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(bytes, { binary: true });
    else this.pendingFrames.push({ data: bytes, binary: true });
  }

  /** Feed one Gemini Live server message (already parsed): audio, transcripts, interruptions, and the set_patient_state codes. */
  onModelMessage(msg) {
    for (const fc of msg.toolCall?.functionCalls ?? []) {
      if (fc.name === 'handle_object') {
        this.handleObject(String(fc.args?.object ?? ''), String(fc.args?.action ?? ''));
        continue;
      }
      if (fc.name !== 'set_patient_state' || !this.sendCodes) continue;
      if (this.objectsPending > 0 || Date.now() < (this.objectBusyUntil ?? 0)) {
        // a hand action is playing: a new motion instruction would cut it short. The latest one goes out once
        // the actions (and the reset after them) are done, so her face is not left on the starting picture's
        this.heldCodes = { emotion: Number(fc.args?.emotionCode), motion: Number(fc.args?.motionCode) };
        this.note(`codes ${fc.args?.emotionCode}/${fc.args?.motionCode} held back (hand action)`);
        continue;
      }
      this.heldCodes = null; // newer than anything held back
      const instruction = codesToInstruction(Number(fc.args?.emotionCode), Number(fc.args?.motionCode));
      if (instruction) {
        this.text(9, instruction);
        this.note(`codes ${fc.args?.emotionCode}/${fc.args?.motionCode} sent`);
      }
    }
    const sc = msg.serverContent ?? msg.server_content;
    if (!sc) return;
    if (sc.inputTranscription?.text) this.studentText += sc.inputTranscription.text;
    if (sc.interrupted) {
      this.endCapture();
      this.note('Gemini interrupted');
      this.dropping = false;
      this.drone = null;
      this.pacer?.reset();
      this.trimmer.reset();
      this.voiceFx?.reset();
      return this.interrupt();
    }
    for (const part of sc.modelTurn?.parts ?? sc.model_turn?.parts ?? []) {
      const d = part.inlineData ?? part.inline_data;
      if (!d?.data || !/^audio\//.test(d.mimeType ?? d.mime_type ?? '')) continue;
      const rate = Number(/rate=(\d+)/.exec(d.mimeType ?? d.mime_type)?.[1]) || SAMPLE_RATE;
      if (rate !== SAMPLE_RATE && !this.warnedRate) {
        this.warnedRate = true;
        this.log(`Gemini audio is ${rate} Hz; Vidu expects ${SAMPLE_RATE} Hz`);
      }
      if (this.dropping) {
        if (this.onCut && this.raw.length < 3000) this.raw.push(Buffer.from(d.data, 'base64'));
        continue;
      }
      // the student's finished question goes out once, as the patient starts answering it
      if (this.sendStudentText && this.studentText.trim()) {
        this.text(9, this.studentText);
        this.studentText = '';
      }
      const bytes = Buffer.from(d.data, 'base64');
      if (this.onCut && this.raw.length < 3000) this.raw.push(bytes);
      this.drone ??= new DroneDetector({ sampleRate: SAMPLE_RATE, hissSeconds: Infinity }); // long hisses are trimmed below, not cut
      if (this.drone.push(new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length - (bytes.length % 2))))) {
        this.dropping = true;
        this.cut = { kind: this.drone.kind, atS: this.raw.reduce((n, b) => n + b.length, 0) / BYTES_PER_S };
        this.interrupt();
        this.emit({ type: 'drone_cut', sound: this.drone.kind });
        this.log(`dropped a reply that turned into a steady ${this.drone.kind === 'hiss' ? 'hiss (over 6 s)' : 'tone'}`);
        continue;
      }
      const trimmed = toBuffer(this.trimmer.push(toInt16(bytes)));
      const shaped = this.voiceFx ? toBuffer(this.voiceFx.push(toInt16(trimmed))) : trimmed;
      this.take(this.pacer ? this.pacer.push(shaped) : shaped);
      if (this.buffered >= (this.reply ? this.chunkBytes : this.startBytes)) this.flush();
    }
    if (sc.outputTranscription?.text) {
      this.text(10, sc.outputTranscription.text);
      this.rawText += sc.outputTranscription.text;
    }
    if (sc.turnComplete || sc.turn_complete || sc.generationComplete || sc.generation_complete) {
      if (!this.dropping) {
        let rest = toBuffer(this.trimmer.end());
        if (this.voiceFx) rest = Buffer.concat([toBuffer(this.voiceFx.push(toInt16(rest))), toBuffer(this.voiceFx.end())]);
        this.take(this.pacer ? Buffer.concat([this.pacer.push(rest), this.pacer.end()]) : rest);
      } else {
        this.trimmer.reset();
        this.voiceFx?.reset();
      }
      if (!this.dropping) this.flush(true);
      else this.pacer?.reset();
      this.dropping = false;
      this.drone = null;
      if (sc.turnComplete || sc.turn_complete) {
        this.studentText = '';
        this.endCapture();
      }
    }
  }

  /** The reply is over: if part of it was cut, hand its whole audio and transcript to onCut (the server saves them). */
  endCapture() {
    if (this.cut && this.onCut) {
      try {
        this.onCut({ kind: this.cut.kind, cutAtS: this.cut.atS, pcm: Buffer.concat(this.raw), transcript: this.rawText.trim() });
      } catch {}
    }
    this.raw = [];
    this.rawText = '';
    this.cut = null;
  }

  take(bytes) {
    if (!bytes?.length) return;
    this.buffer.push(bytes);
    this.buffered += bytes.length;
  }

  /** Send what is buffered in 100 ms frames; at the end of a reply, schedule its estimated end. */
  flush(end = false) {
    if (this.buffered) {
      const all = Buffer.concat(this.buffer);
      this.buffer = [];
      this.buffered = 0;
      // keep whole samples; a stray odd byte waits for the next chunk
      const usable = all.length - (all.length % 2);
      if (usable < all.length) this.take(all.subarray(usable));
      if (usable) {
        this.reply ??= { t0: Date.now(), firstSentAt: null, sentSec: 0, frames: 0, started: false, notes: [] };
        for (let off = 0; off < usable; off += FRAME_BYTES) this.sendAudio(all.subarray(off, Math.min(usable, off + FRAME_BYTES)));
        this.reply.sentSec += usable / BYTES_PER_S;
        this.reply.frames += Math.ceil(usable / FRAME_BYTES);
      }
    }
    if (end && this.reply && !this.reply.ended) {
      this.reply.ended = true;
      this.note('reply end');
    }
    this.armReply();
  }

  /**
   * The speaking estimate for the current reply, timed from when its first frame actually reached
   * Vidu (audio that arrives before conn_init_ack waits): speaking starts startDelayMs later and,
   * once the whole reply is sent, ends after its audio has played in real time.
   */
  armReply() {
    const r = this.reply;
    if (!r || !this.ready) return;
    if (r.firstSentAt == null) {
      r.firstSentAt = Date.now();
      r.startTimer = setTimeout(() => {
        if (this.reply !== r) return;
        r.started = true;
        r.startedAt = Date.now();
        this.emit({ type: 'agent.speak_started' });
      }, this.startDelayMs);
    }
    if (r.ended && !r.endTimer) {
      const endsAt = r.firstSentAt + this.startDelayMs + r.sentSec * 1000;
      r.endTimer = setTimeout(() => this.finishReply(), Math.max(0, endsAt - Date.now()));
    }
  }

  /** The reply is over (or cut): tell the page the character stopped speaking, and log its timing. */
  finishReply(why = null) {
    const r = this.reply;
    if (!r) return;
    this.reply = null;
    clearTimeout(r.startTimer);
    clearTimeout(r.endTimer);
    if (why) r.notes.push(why);
    if (r.started || why) this.emit({ type: why ? 'agent.speak_interrupted' : 'agent.speak_ended' });
    this.log(`reply timing: ${r.sentSec.toFixed(1)} s of audio in ${r.frames} frames; ${r.notes.join(', ') || '-'}`);
  }

  interrupt() {
    this.buffer = [];
    this.buffered = 0;
    this.pendingFrames = this.pendingFrames.filter((f) => !f.binary); // audio still waiting for the character
    if (this.reply) {
      this.signal(7, {});
      this.note('interrupt sent');
      this.finishReply('interrupted');
    }
  }

  /**
   * The patient handles an object on the table (Gemini's handle_object call).
   *
   * objectMode 'motion' (default): the action is described to Vidu as the patient's own slow, careful
   * movement of the real object in the picture (type 9 motion text, objectMotion below). Actions run one
   * at a time: each gets the seconds its movement takes before the next one starts, picking up a second
   * thing first puts down the one in her hand, and the 0-9 code instructions wait while a hand action
   * plays, so nothing interrupts it.
   *
   * objectMode 'reference' (vidu-s2; kept for comparison, not recommended): picking up sends Vidu a cut-out
   * of the object as a reference image (prompt_operation, type 11), putting it down removes it. Vidu's
   * reference images restyle the picture (an "R2V" edit), they do not animate a grasp: on the bench it drew
   * an extra, oversized copy of the cup on the table in 3 of 3 pick-ups and never lifted the real one, and
   * with a motion text as well she held the cup and never let go of it (scripts/vidu-bench, 19 Nov).
   */
  handleObject(name, action) {
    const o = findObject([...this.objects.values()], name);
    if (!o) return this.log(`handle_object: "${name}" is not on the table; ignored`);
    // the naming task's picture card moves only for the task (lookAt, asked for by the page)
    if (o.role === 'card') return this.log(`handle_object: ${action} ${o.name}: the picture card is the naming task's; ignored`);
    if (this.objectMode !== 'reference' || this.model === 'vidu-s1') return this.queueMotion(o, action);
    name = o.name;
    // where it stands, about her ("to her left, close to her, within easy reach"; the page sends it in third person)
    const where = o.where ? ` ${o.where.replace(/^on the table\s*/, '').replace(/\byour\b/g, 'her').replace(/\byou\b/g, 'her')}` : '';
    const desc = o.description || `the ${name}`;
    this.log(`handle_object: ${action} ${name}`);
    if (action === 'put_down') {
      if (this.held && this.objectMode === 'reference' && this.model !== 'vidu-s1') {
        this.signal(11, { prompt_operation: { op_type: 'remove', images: [{ image_id: this.held.imageId }] } });
      } else this.text(9, `She puts the ${name} she is holding back down on the table where it was.`);
      this.held = null;
      return;
    }
    if (action === 'point_at') return this.text(9, `She points with her left hand at ${desc} on the table${where}. She does not pick it up; nothing on the table moves.`);
    const verb = action === 'hand_over' ? 'picks up ... and holds it out toward the person in front of her' : 'picks up ... and holds it';
    const line = `She slowly ${verb.replace('...', `${desc} from the table${where} with her left hand`)}. It is that same ${name} from the table, not a new one; her right hand stays resting; nothing else on the table changes.`;
    if (o.crop) {
      const imageId = `${name.replace(/[^a-z0-9]+/gi, '-')}-${++this.opSeq}`;
      const images = [{ image_uri: o.crop, image_id: imageId, kind: 'object', user_text: line }];
      // one thing in her hand at a time: a new switch replaces the reference set
      this.signal(11, { prompt_operation: { op_type: 'switch', images } });
      this.held = { name, imageId };
    } else {
      this.text(9, line);
      this.held = { name, imageId: null };
    }
  }

  /**
   * The naming task's picture card (the page asks, when it shows a new picture on the card in the video): she
   * leans forward and looks at it, queued like a hand action (so nothing else starts meanwhile), with the reset
   * to the starting pose after it. Only in motion mode, only for an object on the table.
   */
  lookAt(name) {
    const o = findObject([...this.objects.values()], name);
    if (!o) return this.log(`look_at: "${name}" is not on the table; ignored`);
    if (this.objectMode === 'reference' && this.model !== 'vidu-s1') return this.log('look_at: only in motion mode; ignored');
    return this.queueMotion(o, 'look_at');
  }

  /** objectMode 'motion': run the hand actions one after another, each for as long as its movement takes. */
  queueMotion(o, action) {
    // busy from the moment it is queued, so codes that arrive in the same breath wait too
    this.objectsPending = (this.objectsPending ?? 0) + 1;
    this.objectChain = (this.objectChain ?? Promise.resolve()).then(() => this.playMotion(o, action)).finally(() => this.objectsPending--);
    return this.objectChain;
  }

  async playMotion(o, action) {
    if (this.closed) return;
    // one thing in her hand at a time: what she holds goes down first (checked now, when the queue gets here)
    if ((action === 'pick_up' || action === 'hand_over' || action === 'take_one' || action === 'look_at') && this.held && this.held.name !== o.name) {
      const held = this.objects.get(this.held.name);
      if (held) await this.playMotion(held, 'put_down');
      else this.held = null;
    }
    if (action === 'put_down' && this.held?.name !== o.name) {
      this.log(`handle_object: put_down ${o.name}, which she is not holding; ignored`);
      return;
    }
    if (action === 'pick_up' && this.held?.name === o.name && Date.now() - this.held.since < this.holdMs) {
      this.log(`handle_object: pick_up ${o.name}, which she is still holding; ignored`);
      return;
    }
    if (action === 'put_down') {
      // every pick-up movement already ends with the object back on its own spot (objectMotion), and Vidu
      // brings it back to rest by itself anyway: a put-down movement would only make her grab it again and,
      // set down somewhere new, Vidu would draw a second one
      this.log(`handle_object: put_down ${o.name}: already back on its spot, no movement sent`);
      this.emit({ type: 'object.motion', action, object: o.name, seconds: 0 });
      this.held = null;
      return;
    }
    const steps = objectMotion(action, o, { hand: this.hand, holding: this.held?.name === o.name, staged: this.stagedMotion });
    const k = this.motionTimeScale;
    const lastStep = steps.reduce((t, [, , ms]) => Math.max(t, ms), 0);
    const total = (lastStep + MOTION_MS[action]) * k;
    this.log(`handle_object: ${action} ${o.name} (${steps.length} motion step${steps.length > 1 ? 's' : ''}, ${(total / 1000).toFixed(1)} s)`);
    this.emit({ type: 'object.motion', action, object: o.name, seconds: total / 1000 });
    const t0 = Date.now();
    // the next hand action and the 0-9 codes wait for the reset below as well
    const resetAt = this.resetAfterMs > 0 ? t0 + Math.max(total, (lastStep + this.resetAfterMs) * k) : 0;
    this.objectBusyUntil = Math.max(t0 + total, resetAt);
    if (action === 'pick_up' || action === 'hand_over') this.held = { name: o.name, imageId: null, since: Date.now() };
    // a tissue or a pen taken out of a container is not the container: nothing to put back on the table
    if (action === 'put_down' || action === 'take_one') this.held = null;
    for (const [i, [, text, ms]] of steps.entries()) {
      if (ms) await sleep((ms - (steps[i - 1]?.[2] ?? 0)) * k);
      if (this.closed) return;
      this.text(9, text);
    }
    if (!resetAt) {
      await sleep(Math.max(0, this.objectBusyUntil - Date.now()));
      return this.sendHeldCodes();
    }
    // Vidu does not always end a movement by itself: on the bench (30 Nov) she froze holding a tissue up, and each
    // later action turned the thing in her hand into the next object (the tissue became a stethoscope, then a pen)
    // instead of reaching for the real one. So once the movement and its put-back are over she goes back to the
    // starting picture's pose (type 15), and only then does anything else start; not in the middle of a reply,
    // as the reset closes her mouth
    await sleep(Math.max(0, resetAt - Date.now()));
    for (let i = 0; i < 50 && this.reply && !this.reply.ended && !this.closed; i++) await sleep(200);
    if (this.closed) return;
    this.resetPose();
    this.log(`handle_object: ${action} ${o.name} done; back to the starting pose`);
    this.emit({ type: 'object.reset', object: o.name });
    // whatever she held is back on its spot by now (every pick-up ends with the put-back)
    if (this.held?.name === o.name) this.held = null;
    this.sendHeldCodes();
  }

  /** The latest 0-9 codes held back during hand actions, sent once no other hand action is queued after this one. */
  sendHeldCodes() {
    const c = this.heldCodes;
    if (!c || this.closed || this.objectsPending > 1) return;
    this.heldCodes = null;
    const instruction = codesToInstruction(c.emotion, c.motion);
    if (!instruction || !this.sendCodes) return;
    this.text(9, instruction);
    this.note(`codes ${c.emotion}/${c.motion} sent after the hand action`);
  }

  listening() {} // Vidu has no listening state to set; the character idles on its own

  /** The rest of this reply is Gemini's disclaimer (disclaimer-guard.js): drop what has not gone to Vidu yet; the reply then ends as usual. */
  cutRest() {
    this.buffer = [];
    this.buffered = 0;
    this.pacer?.reset();
    this.note('disclaimer cut');
  }

  note(label) {
    const r = this.reply;
    if (r && r.notes.length < 40) r.notes.push(`${label} +${((Date.now() - r.t0) / 1000).toFixed(1)}s`);
  }

  async stop(reason = 'client_hangup') {
    if (this.closed) return;
    this.finishReply();
    this.signal(5, { hangup: { hangup_reason: 'client_hangup' } }, true);
    this.closed = true;
    clearTimeout(this.initTimer);
    await sleep(200);
    try {
      this.ws?.close();
    } catch {}
    if (this.liveId) {
      const live = await getLive(this.host, this.apiKey, this.liveId).catch(() => null);
      const cost = live ? `, ${live.billed_seconds ?? '?'} s billed, ${live.credits_cost ?? '?'} credits` : '';
      this.log(`Vidu session ${this.liveId} stopped (${reason}${cost})`);
    }
  }
}
