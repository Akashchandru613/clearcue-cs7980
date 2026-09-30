// Thin client for the Gemini Live API (BidiGenerateContent) through the local
// relay at /live. Handles setup, session resumption on GoAway, and message
// normalization (Vertex and the Gemini API may differ in key casing).

import { ACCESS_KEY, STUDENT_TOKEN } from './access.js';
const camel = (key) => key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

function camelize(value) {
  if (Array.isArray(value)) return value.map(camelize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[camel(k)] = k === 'data' ? v : camelize(v);
    return out;
  }
  return value;
}

/**
 * Events: 'status' {detail: string}, 'setupComplete', 'message' {detail: msg},
 * 'closed' {detail: {code, reason, willResume}}, 'resumed'
 */
export class LiveSession extends EventTarget {
  constructor({ backend, query = {} }) {
    super();
    this.backend = backend;
    this.query = query; // extra /live parameters (e.g. liveavatar=<session>)
    this.ws = null;
    this.setup = null;
    this.resumeHandle = null;
    this.userClosed = false;
    this.resumeAttempts = 0;
  }

  /** Connect and send setup. Resolves on setupComplete. */
  connect(setup) {
    this.setup = setup;
    this.userClosed = false;
    return this.open(false);
  }

  open(resuming) {
    const message = structuredClone(this.setup);
    if (message.setup.sessionResumption) {
      message.setup.sessionResumption = this.resumeHandle && resuming ? { handle: this.resumeHandle } : {};
    }
    const params = new URLSearchParams({ backend: this.backend, ...this.query, ...(ACCESS_KEY ? { key: ACCESS_KEY } : {}), ...(STUDENT_TOKEN ? { s: STUDENT_TOKEN } : {}) });
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live?${params}`;
    this.status(resuming ? 'Resuming session…' : 'Connecting…');

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      this.ws = ws;
      let ready = false;
      this.rejectPending = reject;

      ws.onopen = () => {
        ws.send(JSON.stringify(message));
        this.status('Waiting for setupComplete…');
      };
      ws.onmessage = async (ev) => {
        const raw = typeof ev.data === 'string' ? ev.data : await ev.data.text();
        let msg;
        try {
          msg = camelize(JSON.parse(raw));
        } catch {
          return;
        }
        if (msg.setupComplete !== undefined && !ready) {
          ready = true;
          this.rejectPending = null;
          this.resumeAttempts = 0;
          this.status(resuming ? 'Resumed' : 'Connected');
          this.dispatchEvent(new Event(resuming ? 'resumed' : 'setupComplete'));
          resolve();
        }
        if (msg.sessionResumptionUpdate?.resumable && msg.sessionResumptionUpdate.newHandle) {
          this.resumeHandle = msg.sessionResumptionUpdate.newHandle;
        }
        if (msg.goAway) this.handleGoAway(msg.goAway);
        this.dispatchEvent(new CustomEvent('message', { detail: msg }));
      };
      ws.onclose = (ev) => {
        if (this.ws !== ws) return; // superseded by a resume
        const willResume =
          !this.userClosed && (ready || resuming) && Boolean(this.resumeHandle) && ev.code !== 1000 && this.resumeAttempts < 3;
        // beforeSetup is only reported for the first connection; connect()'s rejection covers it.
        const beforeSetup = !ready && !resuming;
        this.dispatchEvent(new CustomEvent('closed', { detail: { code: ev.code, reason: ev.reason, willResume, beforeSetup } }));
        if (!ready) reject(new Error(ev.reason || `Connection closed (${ev.code}) before setup completed`));
        if (willResume) {
          this.resumeAttempts++;
          this.open(true).catch(() => {});
        }
      };
    });
  }

  /** A message for the local relay itself (e.g. {liveAvatarCommand}), not forwarded to Gemini. */
  sendRelay(message) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  handleGoAway(goAway) {
    this.status(`Server asked to reconnect (time left: ${goAway.timeLeft ?? '?'})`);
    if (!this.resumeHandle || this.userClosed) return;
    const old = this.ws;
    this.ws = null; // ignore the old socket's close event
    this.open(true)
      .then(() => old?.close(1000))
      .catch(() => {});
  }

  status(text) {
    this.dispatchEvent(new CustomEvent('status', { detail: text }));
  }

  get isOpen() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  send(obj) {
    if (this.isOpen) this.ws.send(JSON.stringify(obj));
  }

  sendAudio(base64) {
    this.send({ realtimeInput: { audio: { data: base64, mimeType: 'audio/pcm;rate=16000' } } });
  }

  sendVideoFrame(base64, mimeType = 'image/jpeg') {
    this.send({ realtimeInput: { video: { data: base64, mimeType } } });
  }

  sendText(text) {
    this.send({ realtimeInput: { text } });
  }

  /** Add silent context (stage directions) without requesting a reply. */
  sendContext(text, turnComplete = false) {
    this.send({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete } });
  }

  activityStart() {
    this.send({ realtimeInput: { activityStart: {} } });
  }

  activityEnd() {
    this.send({ realtimeInput: { activityEnd: {} } });
  }

  audioStreamEnd() {
    this.send({ realtimeInput: { audioStreamEnd: true } });
  }

  sendToolResponse(functionResponses) {
    this.send({ toolResponse: { functionResponses } });
  }

  close() {
    this.userClosed = true;
    this.rejectPending?.(Object.assign(new Error('Cancelled'), { cancelled: true }));
    this.rejectPending = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000);
  }
}
