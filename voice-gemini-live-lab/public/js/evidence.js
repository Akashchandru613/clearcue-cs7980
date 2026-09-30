// Session evidence, kept separate the way VOICE separates its records:
//   turns         ~ SessionTurn        (dialogue exchanges)
//   events        ~ interaction events (cues, playback, interruptions, codes)
//   taskEvidence  ~ SessionEvidence    (per-item task submissions)
//   taskProgress  ~ SessionTaskProgress
// A saved turn is not a finished task, and neither is a completed session.

export class EvidenceRecorder extends EventTarget {
  constructor() {
    super();
    this.clear();
  }

  clear() {
    this.session = null;
    this.turns = [];
    this.events = [];
    this.taskEvidence = [];
    this.taskProgress = {};
    this.usage = null;
    this.feedback = null;
    this.expressions = null; // the student's facial expression over the session (face-emotion.js), set when it ends
    this.movements = null; // the student's movements over the session (movement.js), set when it ends
    this.t0 = 0;
    this.changed();
  }

  start(meta) {
    this.clear();
    this.t0 = performance.now();
    this.session = { id: crypto.randomUUID(), startedAt: new Date().toISOString(), endedAt: null, ...meta };
    this.event('session_start', { backend: meta.backend, model: meta.model, avatarMode: meta.avatarMode });
  }

  get active() {
    return Boolean(this.session && !this.session.endedAt);
  }

  /** Milliseconds since session start. */
  t() {
    return this.t0 ? Math.round(performance.now() - this.t0) : 0;
  }

  event(type, data = {}) {
    if (!this.session || this.session.endedAt) return;
    const entry = { t: this.t(), type, ...data };
    this.events.push(entry);
    this.dispatchEvent(new CustomEvent('event', { detail: entry }));
    this.changed();
    return entry;
  }

  /** Returns the stored record so callers can keep filling it as streaming text arrives. */
  addTurn(turn) {
    turn.idx = this.turns.length;
    if (this.active) this.turns.push(turn);
    this.changed();
    return turn;
  }

  addTaskEvidence(record) {
    if (!this.active) return;
    this.taskEvidence.push(record);
    this.changed();
  }

  completeTask(taskId) {
    if (!this.session) return;
    this.taskProgress[taskId] = { completed: true, completedAt: this.t() };
    this.event('task_complete', { taskId });
  }

  end() {
    if (!this.session || this.session.endedAt) return;
    this.event('session_end');
    this.session.endedAt = new Date().toISOString();
    this.changed();
  }

  stats() {
    const latencies = this.turns.filter((t) => t.role === 'patient' && Number.isFinite(t.latencyMs)).map((t) => t.latencyMs);
    const mean = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;
    const sorted = [...latencies].sort((a, b) => a - b);
    return {
      learnerTurns: this.turns.filter((t) => t.role === 'learner').length,
      patientTurns: this.turns.filter((t) => t.role === 'patient').length,
      meanLatencyMs: mean,
      medianLatencyMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
      interruptions: this.events.filter((e) => e.type === 'interrupted').length,
      cues: this.events.filter((e) => e.type === 'cue').length,
      items: this.taskEvidence.length,
      durationMs: this.session ? (this.session.endedAt ? Date.parse(this.session.endedAt) - Date.parse(this.session.startedAt) : this.t()) : 0,
    };
  }

  toJSON() {
    return {
      schema: 'voice-live-lab/evidence@1',
      session: this.session,
      stats: this.stats(),
      turns: this.turns,
      events: this.events,
      taskEvidence: this.taskEvidence,
      taskProgress: this.taskProgress,
      usage: this.usage,
      feedback: this.feedback,
      expressions: this.expressions,
      movements: this.movements,
    };
  }

  /** Compact view for the feedback model (drops noisy playback events). */
  forFeedback() {
    const keep = new Set(['cue', 'stimulus', 'item_outcome', 'interrupted', 'patient_state', 'task_start', 'task_complete']);
    return {
      patient: this.session?.profile?.name,
      aphasia: this.session?.profile?.summary,
      task: this.session?.taskLabel,
      turns: this.turns.map((t) => ({ at: fmt(t.startedAt), role: t.role, text: t.text, latencyMs: t.latencyMs, interrupted: t.interrupted || undefined })),
      events: this.events.filter((e) => keep.has(e.type)).map((e) => ({ ...e, at: fmt(e.t), t: undefined })),
      taskEvidence: this.taskEvidence,
      stats: this.stats(),
    };
  }

  changed() {
    this.dispatchEvent(new Event('change'));
  }
}

export function fmt(ms) {
  if (!Number.isFinite(ms)) return '--:--';
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
