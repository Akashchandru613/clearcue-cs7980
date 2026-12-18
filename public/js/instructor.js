// The instructor's class pages (classroom.js): every student's submitted sessions with the AI's analysis and a
// grading form (nothing reaches the student until the grade is released), the roster with each student's personal
// sign-in link, and the assignments students practise. On a hosted copy the page's link carries the staff key
// (?key=…&admin=…), which access.js adds to every request.
import { keepKeys, withKey, ADMIN_KEY, ADMIN_KEY_REMEMBERED, rememberAdminKey, forgetAdminKey } from './access.js';
import { DEFAULT_PROFILES, APHASIA_TYPES, currentProfile } from './profiles.js';
import { TASKS, OUTCOMES, CUES } from './tasks.js';
import { OUT_OF } from './rubric.js';
import { ask } from './ask.js';

const LAB_STORE_KEY = 'voice-live-lab:v1'; // the lab's own settings in this browser (app.js): its edited patients
const AVATARS = { '3d': '3D patient', local: '2D face', vidu: 'Vidu photoreal', heygen: 'HeyGen photoreal' }; // older assignments may name the others
// patients with a built-in Vidu photo (the server's reference): a photo uploaded in one browser never reaches a student's
const VIDU_PATIENTS = ['maria', 'ben'];
const main = document.getElementById('classMain');
let pollTimer = null;

// ---- small helpers ------------------------------------------------------------------------------------------------
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (['value', 'checked', 'disabled', 'selected', 'hidden'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const fill = (el, ...children) => {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
};
const note = (text, tone = '') => h('p', { class: `note ${tone}` }, text);
const button = (label, onclick, { cls = 'btn small', disabled, title, type = 'button' } = {}) => h('button', { class: cls, type, onclick, disabled, title }, label);
const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—');
const clock = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const pct = (x) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '—');
const secondsOf = (at) => {
  const m = /^(\d{1,3}):(\d{1,2})/.exec(String(at ?? '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `The server answered ${res.status}`), { status: res.status });
  return data;
}

function failed(err) {
  if (err.status === 403) return askStaffKey();
  fill(main, h('div', { class: 'class-inner' }, note(`Something went wrong: ${err.message}`, 'warn')));
}

/** Without the staff key the class pages refuse: ask for it once and keep it in this browser (access.js). */
function askStaffKey() {
  const wrong = !!ADMIN_KEY;
  if (ADMIN_KEY_REMEMBERED) forgetAdminKey();
  const input = h('input', { type: 'password', id: 'staffKeyInput', autocomplete: 'off', placeholder: 'Staff key', style: 'max-width:320px' });
  const submit = (e) => {
    e.preventDefault();
    if (!input.value.trim()) return input.focus();
    rememberAdminKey(input.value);
    location.reload();
  };
  fill(
    main,
    h(
      'div',
      { class: 'class-inner' },
      h('h2', {}, 'Staff key needed'),
      note(
        wrong
          ? 'That staff key did not work. Check it and try again.'
          : 'Class & grading is for instructors. Enter the staff key once; this browser remembers it. It is the admin= part of the “Staff: class and grading” link.',
        wrong ? 'warn' : '',
      ),
      h('form', { class: 'row', onsubmit: submit }, input, button('Open class pages', null, { cls: 'btn primary', type: 'submit' })),
    ),
  );
  input.focus();
}

/** The status of the AI's analysis and of the grade, as short labels. */
function aiLabel(ai = {}) {
  return (
    { waiting: 'Waiting for the video', queued: 'Waiting for analysis', analyzing: 'AI analysing…', failed: 'Analysis failed' }[ai.status] ??
    (ai.status === 'done' ? (ai.suggestedScore != null ? `AI suggests ${ai.suggestedScore} / ${OUT_OF}` : 'AI analysed') : '—')
  );
}
function gradeLabel(review = {}) {
  if (review.status === 'released') return `Released · ${review.score} / ${OUT_OF}`;
  if (review.status === 'draft') return review.score != null ? `Draft · ${review.score} / ${OUT_OF}` : 'Draft';
  return 'Not graded';
}
const pendingAi = (ai) => ['waiting', 'queued', 'analyzing'].includes(ai?.status);

// ---- navigation: #submissions, #students, #assignments, #review/<id> ----------------------------------------------
function route() {
  clearTimeout(pollTimer);
  const [name, id] = location.hash.replace(/^#/, '').split('/');
  const view = ['students', 'assignments'].includes(name) ? name : 'submissions';
  for (const b of document.querySelectorAll('.student-nav button')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  if (name === 'review' && /^[0-9a-f]{16}$/.test(id ?? '')) return renderReview(id).catch(failed);
  if (view === 'students') return renderStudents().catch(failed);
  if (view === 'assignments') return renderAssignments().catch(failed);
  return renderSubmissions().catch(failed);
}
for (const b of document.querySelectorAll('.student-nav button')) b.addEventListener('click', () => (location.hash = b.dataset.view));
window.addEventListener('hashchange', route);
document.getElementById('labLink').href = keepKeys('/');
// a staff key typed on this page is kept in this browser: let the instructor forget it on a shared computer
if (ADMIN_KEY_REMEMBERED) {
  const forget = h('a', { class: 'badge badge-link', href: '#', title: 'Remove the staff key from this browser' }, 'Forget staff key');
  forget.addEventListener('click', (e) => {
    e.preventDefault();
    forgetAdminKey();
    location.reload();
  });
  document.querySelector('.top-status').append(forget);
}

// ---- submissions --------------------------------------------------------------------------------------------------
let listFilter = 'all';
async function renderSubmissions() {
  const { submissions } = await api('/api/class/submissions');
  const shown = submissions.filter((s) => listFilter === 'all' || (listFilter === 'review' ? s.review.status !== 'released' : s.review.status === 'released'));
  const toReview = submissions.filter((s) => s.review.status !== 'released').length;
  const filterBtn = (id, label) => h('button', { type: 'button', 'aria-pressed': String(listFilter === id), onclick: () => ((listFilter = id), renderSubmissions().catch(failed)) }, label);
  fill(
    main,
    h(
      'div',
      { class: 'class-inner' },
      h('div', { class: 'class-head' }, h('h2', {}, 'Submissions'), h('div', { class: 'seg' }, filterBtn('all', `All (${submissions.length})`), filterBtn('review', `To grade (${toReview})`), filterBtn('released', 'Released'))),
      submissions.length
        ? h(
            'div',
            { class: 'table-wrap' },
            h(
              'table',
              { class: 'class-table' },
              h('thead', {}, h('tr', {}, ['Student', 'Assignment', 'Submitted', 'Length', 'AI analysis', 'Grade', ''].map((t) => h('th', { scope: 'col' }, t)))),
              h(
                'tbody',
                {},
                shown.map((s) =>
                  h(
                    'tr',
                    {},
                    h('td', {}, h('strong', {}, s.studentName)),
                    h('td', {}, s.assignmentTitle),
                    h('td', {}, when(s.submittedAt)),
                    h('td', { class: 'num' }, s.durationS ? clock(s.durationS) : '—'),
                    h('td', {}, h('span', { class: `chip-status ai-${s.ai.status}` }, aiLabel(s.ai))),
                    h('td', {}, h('span', { class: `chip-status grade-${s.review.status}` }, gradeLabel(s.review))),
                    h('td', {}, h('a', { class: 'btn small', href: `#review/${s.id}` }, s.review.status === 'released' ? 'Open' : 'Review')),
                  ),
                ),
              ),
            ),
          )
        : note('No submissions yet. When a student finishes a session from their personal link, it appears here and the AI starts analysing it.'),
    ),
  );
  if (submissions.some((s) => pendingAi(s.ai))) pollTimer = setTimeout(() => location.hash.startsWith('#review') || renderSubmissions().catch(failed), 8000);
}

// ---- one submission: the recording, the record, the AI's analysis and the grade ---------------------------------
async function renderReview(id) {
  const { submission: sub } = await api(`/api/class/submissions/${id}`);
  const ev = sub.evidence ?? {};
  const parts = sub.recording?.parts ?? [];
  const offset = Number(sub.video?.offsetS) || 0;
  const video = parts.length ? h('video', { class: 'review-video', src: withKey(parts[0].file), controls: true, preload: 'metadata', playsinline: true }) : null;
  /** Session time (seconds) → the recording: the recording starts a moment after the session. */
  const seek = (sec) => {
    if (!video || sec == null) return;
    video.currentTime = Math.max(0, sec - offset);
    video.play().catch(() => {});
    video.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const at = (sec, label = clock(sec)) => (video && sec != null ? h('button', { type: 'button', class: 'at', onclick: () => seek(sec), title: 'Play the recording from here' }, label) : h('span', { class: 'at' }, label));

  const turns = (ev.turns ?? []).filter((t) => String(t.text ?? '').trim());
  const transcript = h(
    'ol',
    { class: 'review-transcript' },
    turns.map((t) => h('li', { class: t.role }, at((t.startedAt ?? 0) / 1000), h('span', { class: 'who' }, t.role === 'learner' ? sub.studentName.split(' ')[0] : ev.session?.profile?.name ?? 'Patient'), h('span', { class: 'said' }, String(t.text).trim(), t.interrupted ? h('em', {}, ' (cut off)') : null))),
  );
  const outcomeLabel = (o) => OUTCOMES.find((x) => x.id === o)?.label ?? o ?? '—';
  const cueLabel = (c) => CUES.find((x) => x.id === c)?.label ?? c;
  const items = ev.taskEvidence ?? [];
  const taskTable = items.length
    ? h(
        'table',
        { class: 'class-table compact' },
        h('thead', {}, h('tr', {}, ['Item', 'Outcome', 'Cues', 'Patient said'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, items.map((r) => h('tr', {}, h('td', {}, r.target ?? r.itemId), h('td', {}, outcomeLabel(r.outcome)), h('td', {}, r.cues?.length ? r.cues.map((c) => cueLabel(c.type)).join(', ') : 'none'), h('td', {}, r.patientResponse || '—')))),
      )
    : note('No task items were recorded.');

  const mv = ev.movements;
  const ex = ev.expressions;
  const paces = turns.filter((t) => t.role === 'learner' && t.pace?.syllablesPerSecond).map((t) => t.pace.syllablesPerSecond);
  const mainExpr = ex?.seconds ? Object.entries(ex.seconds).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${Math.round(v)} s`).join(', ') : null;
  const measures = h(
    'dl',
    { class: 'measures' },
    [
      ['Facing the patient', mv ? pct(mv.share?.facing) : '—'],
      ['Nods · gestures · pointing', mv ? `${mv.counts?.nod ?? 0} · ${mv.counts?.gesture ?? 0} · ${mv.counts?.point ?? 0}` : '—'],
      ['Speaking pace', paces.length ? `${(paces.reduce((a, b) => a + b, 0) / paces.length).toFixed(1)} syllables/s on average` : '—'],
      ['Talked over the patient', `${ev.stats?.interruptions ?? 0} times`],
      ['Facial expression (estimate)', mainExpr ?? '—'],
    ].map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
  );

  // the AI's analysis: refreshed in place while it runs, so the video and the form are left alone
  const aiBox = h('section', { class: 'card review-ai' });
  const drawAi = (s) => fill(aiBox, aiCard(s, at));

  // the grade
  const review = sub.review ?? {};
  const fromAi = !review.feedback && Boolean(sub.ai?.analysis?.feedbackDraft);
  const feedback = h('textarea', { class: 'grade-text', rows: 10, value: review.feedback || sub.ai?.analysis?.feedbackDraft || '', 'aria-label': 'Feedback to the student' });
  const score = h('input', { type: 'number', class: 'grade-score-input', min: 0, max: OUT_OF, step: 0.5, value: review.score ?? sub.ai?.suggestedScore ?? '', 'aria-label': `Score out of ${OUT_OF}` });
  let edited = false;
  feedback.addEventListener('input', () => (edited = true));
  score.addEventListener('input', () => (edited = true));
  const message = h('p', { class: 'note', role: 'status' });
  const send = async (action) => {
    if (action === 'release' && score.value === '') {
      message.textContent = 'Give a score before releasing the grade.';
      message.className = 'note warn';
      return;
    }
    if (action === 'release' && !(await ask(`Release this feedback and a score of ${score.value} / ${OUT_OF} to ${sub.studentName}? They will see it under My grades.`, { ok: 'Release' }))) return;
    if (action === 'withdraw' && !(await ask(`Withdraw the grade from ${sub.studentName}? They will see "Awaiting review" again.`, { ok: 'Withdraw' }))) return;
    try {
      await api(`/api/class/submissions/${sub.id}/review`, { method: 'POST', body: { action, feedback: feedback.value, score: score.value === '' ? null : Number(score.value) } });
      renderReview(sub.id).catch(failed);
    } catch (err) {
      message.textContent = err.message;
      message.className = 'note warn';
    }
  };
  const released = review.status === 'released';
  const gradeBox = h(
    'section',
    { class: 'card review-grade' },
    h('h3', {}, 'Your feedback and grade'),
    fromAi ? note("Filled in from the AI's draft: edit it before you release it.") : null,
    h('label', { class: 'field' }, h('span', {}, 'Feedback to the student'), feedback),
    h('div', { class: 'row grade-row' }, h('label', { class: 'field inline' }, h('span', {}, 'Score'), score, h('span', { class: 'muted' }, `/ ${OUT_OF}`)), sub.ai?.suggestedScore != null ? h('span', { class: 'muted' }, `AI suggests ${sub.ai.suggestedScore}`) : null),
    note(released ? `Released to ${sub.studentName} on ${when(review.releasedAt)}. Saving shows your changes to them at once.` : `Not released: ${sub.studentName} sees "Awaiting review".`, released ? 'ok' : ''),
    h(
      'div',
      { class: 'row' },
      button(released ? 'Save changes' : 'Save draft', () => send('save'), { cls: 'btn' }),
      released ? button('Withdraw', () => send('withdraw'), { cls: 'btn' }) : button('Release to student', () => send('release'), { cls: 'btn primary' }),
    ),
    message,
  );

  fill(
    main,
    h(
      'div',
      { class: 'class-inner wide' },
      h('a', { class: 'back', href: '#submissions' }, '← All submissions'),
      h('div', { class: 'class-head' }, h('h2', {}, `${sub.studentName} · ${sub.assignmentTitle}`), h('p', { class: 'muted' }, [when(sub.submittedAt), sub.session?.durationS ? clock(sub.session.durationS) : null, sub.session?.patient, sub.session?.task].filter(Boolean).join(' · '))),
      h(
        'div',
        { class: 'review-grid' },
        h(
          'div',
          { class: 'review-col' },
          h(
            'section',
            { class: 'card' },
            h('h3', {}, 'Recording'),
            video ?? note('No recording was saved for this session.', 'warn'),
            parts.length > 1 ? h('div', { class: 'row' }, parts.map((p, i) => button(`Part ${i + 1}`, () => ((video.src = withKey(p.file)), video.play().catch(() => {}))))) : null,
          ),
          h('section', { class: 'card' }, h('h3', {}, 'Measured during the session'), measures),
          h('section', { class: 'card' }, h('h3', {}, 'Task'), taskTable),
          h('section', { class: 'card' }, h('h3', {}, `Transcript (${turns.length} turns)`), turns.length ? transcript : note('No transcript.')),
        ),
        h('div', { class: 'review-col' }, aiBox, gradeBox),
      ),
    ),
  );
  drawAi(sub);
  // while the AI is still at work: check again, and fill the form with its draft if it is still untouched
  const poll = async () => {
    if (location.hash !== `#review/${id}`) return;
    try {
      const { submission: s } = await api(`/api/class/submissions/${id}`);
      drawAi(s);
      if (s.ai?.status === 'done' && !edited && !s.review?.feedback) {
        feedback.value = s.ai.analysis?.feedbackDraft ?? '';
        if (s.ai.suggestedScore != null) score.value = s.ai.suggestedScore;
      }
      if (pendingAi(s.ai)) pollTimer = setTimeout(poll, 5000);
    } catch {}
  };
  if (pendingAi(sub.ai)) pollTimer = setTimeout(poll, 5000);
}

/** The AI's analysis: its status, then the suggested score, the rubric, strengths and things to work on. */
function aiCard(sub, at) {
  const ai = sub.ai ?? {};
  const rerun = button(ai.status === 'failed' ? 'Try again' : 'Analyse again', async () => {
    await api(`/api/class/submissions/${sub.id}/analyze`, { method: 'POST' }).catch(() => {});
    location.hash === `#review/${sub.id}` && renderReview(sub.id).catch(failed);
  });
  if (ai.status !== 'done') {
    return [
      h('h3', {}, "AI's analysis"),
      pendingAi(ai) ? h('p', { class: 'ai-wait' }, h('span', { class: 'submit-spinner small', 'aria-hidden': 'true' }), aiLabel(ai), ai.status === 'waiting' ? ' (it starts once the video copy arrives, or after 10 minutes without it)' : '') : null,
      ai.status === 'failed' ? note(`The analysis failed: ${ai.error ?? 'unknown error'}`, 'warn') : null,
      ai.status === 'failed' || !ai.status ? rerun : null,
    ];
  }
  const a = ai.analysis ?? {};
  const momentList = (moments) => (moments?.length ? h('ul', { class: 'moments' }, moments.map((m) => h('li', {}, at(secondsOf(m.at), m.at || '—'), ' ', m.note))) : null);
  return [
    h('div', { class: 'ai-head' }, h('h3', {}, "AI's analysis"), h('div', { class: 'ai-score' }, h('strong', {}, ai.suggestedScore ?? '—'), h('span', {}, ` / ${OUT_OF} suggested`))),
    h('p', { class: 'muted small' }, `${ai.model ?? 'AI'} · ${ai.usedVideo ? 'watched the video and read the session record' : 'read the session record (transcript, timing, camera notes)'} · ${when(ai.at)}`),
    ai.videoNote && !ai.usedVideo ? note(ai.videoNote, 'warn') : null,
    a.summary ? h('p', { class: 'ai-summary' }, a.summary) : null,
    h(
      'div',
      { class: 'criteria' },
      (a.criteria ?? []).map((c) =>
        h(
          'details',
          { class: 'criterion' },
          h(
            'summary',
            {},
            h('span', { class: 'c-label' }, c.label),
            c.observed ? h('span', { class: 'c-bar', 'aria-hidden': 'true' }, h('span', { style: `width:${c.score * 10}%` })) : null,
            h('span', { class: 'c-score' }, c.observed ? `${c.score} / 10` : 'not observed'),
          ),
          c.rationale ? h('p', {}, c.rationale) : null,
          momentList(c.moments),
        ),
      ),
    ),
    a.strengths?.length ? [h('h4', {}, 'Strengths'), h('ul', {}, a.strengths.map((x) => h('li', {}, x)))] : null,
    a.improvements?.length ? [h('h4', {}, 'To work on'), h('ul', {}, a.improvements.map((x) => h('li', {}, x)))] : null,
    a.caveats?.length ? [h('h4', {}, 'Limits of this analysis'), h('ul', { class: 'muted' }, a.caveats.map((x) => h('li', {}, x)))] : null,
    ai.input ? h('details', { class: 'ai-input' }, h('summary', {}, 'What the AI read'), h('pre', { class: 'log' }, ai.input)) : null,
    h('div', { class: 'row' }, rerun),
  ];
}

// ---- students -----------------------------------------------------------------------------------------------------
const linkFor = (token) => `${location.origin}/?s=${token}`;
async function renderStudents(flash = null) {
  const { students } = await api('/api/class/students');
  const name = h('input', { type: 'text', placeholder: 'Full name', required: true, 'aria-label': 'Student name', autocomplete: 'off' });
  const email = h('input', { type: 'email', placeholder: 'Email (optional)', 'aria-label': 'Student email', autocomplete: 'off' });
  const message = h('p', { class: 'note', role: 'status' }, flash ?? '');
  const copy = async (s) => {
    try {
      await navigator.clipboard.writeText(linkFor(s.token));
      message.textContent = `Copied ${s.name}'s link. Send it to them only: it signs them in.`;
    } catch {
      message.textContent = `Copy ${s.name}'s sign-in link and send it to them only: ${linkFor(s.token)}`; // no clipboard here
    }
  };
  const act = async (s, what) => {
    const q = what === 'link' ? `Make a new link for ${s.name}? Their old link stops working.` : `Remove ${s.name}? Their link stops working; their submitted sessions stay.`;
    if (!(await ask(q, { ok: what === 'link' ? 'Make a new link' : 'Remove', danger: what !== 'link' }))) return;
    await api(`/api/class/students/${s.id}/${what}`, { method: 'POST' });
    renderStudents(what === 'link' ? `${s.name} has a new link: copy it and send it to them.` : `${s.name} was removed.`).catch(failed);
  };
  fill(
    main,
    h(
      'div',
      { class: 'class-inner' },
      h('div', { class: 'class-head' }, h('h2', {}, 'Students'), h('p', { class: 'muted' }, 'Each student gets a personal sign-in link. Send each link to its student only: anyone with it can practise and see that student’s released grades.')),
      h(
        'form',
        {
          class: 'class-form',
          onsubmit: async (e) => {
            e.preventDefault();
            try {
              const { student } = await api('/api/class/students', { method: 'POST', body: { name: name.value, email: email.value } });
              renderStudents(`${student.name} added. Copy their link and send it to them.`).catch(failed);
            } catch (err) {
              message.textContent = err.message;
            }
          },
        },
        name,
        email,
        h('button', { class: 'btn primary', type: 'submit' }, 'Add student'),
      ),
      message,
      students.length
        ? h(
            'div',
            { class: 'table-wrap' },
            h(
              'table',
              { class: 'class-table' },
              h('thead', {}, h('tr', {}, ['Name', 'Email', 'Sessions', 'Sign-in link', ''].map((t) => h('th', { scope: 'col' }, t)))),
              h(
                'tbody',
                {},
                students.map((s) =>
                  h(
                    'tr',
                    {},
                    h('td', {}, h('strong', {}, s.name)),
                    h('td', {}, s.email || '—'),
                    h('td', { class: 'num' }, String(s.submissions ?? 0)),
                    h('td', {}, button('Copy link', () => copy(s))),
                    h('td', { class: 'actions' }, button('New link', () => act(s, 'link')), button('Remove', () => act(s, 'remove'))),
                  ),
                ),
              ),
            ),
          )
        : note('No students yet. Add each student by name to make their sign-in link.'),
    ),
  );
}

// ---- assignments --------------------------------------------------------------------------------------------------
function labSettings() {
  try {
    return JSON.parse(localStorage.getItem(LAB_STORE_KEY) || 'null');
  } catch {
    return null;
  }
}

async function renderAssignments(flash = null) {
  const [{ assignments }, config] = await Promise.all([api('/api/class/assignments'), api('/api/config').catch(() => ({}))]);
  const lab = labSettings();
  // the patients as edited in the lab in this browser, else the built-in ones
  // (a copy saved by an older version of the lab, such as November's, is replaced by today's Maria or Ben)
  const profiles = structuredClone(DEFAULT_PROFILES);
  for (const [id, saved] of Object.entries(lab?.profiles ?? {})) if (saved && typeof saved === 'object') profiles[id] = currentProfile({ ...saved, id: saved.id ?? id });
  const title = h('input', { type: 'text', required: true, placeholder: 'e.g. Week 3: object naming with Maria', 'aria-label': 'Title' });
  const instructions = h('textarea', { rows: 4, placeholder: 'What the student should do, as they will read it before starting.', 'aria-label': 'Instructions' });
  const opt = (v, label, disabled = false) => h('option', { value: v, disabled }, label);
  const patient = h('select', { 'aria-label': 'Patient' }, Object.values(profiles).filter((p) => VIDU_PATIENTS.includes(p.id)).map((p) => opt(p.id, `${p.name}${p.aphasiaType ? ` · ${p.severity ?? ''} ${APHASIA_TYPES[p.aphasiaType]?.label ?? p.aphasiaType}` : ''}`)));
  patient.value = profiles.maria ? 'maria' : Object.keys(profiles)[0];
  const avatar = h(
    'select',
    { 'aria-label': 'Avatar' },
    opt('vidu', config.vidu ? 'Vidu photoreal (about $18 per hour of practice)' : 'Vidu photoreal (not set up: VIDU_API_KEY missing)'),
  );
  // the tasks of the session: a student can do several, one after another, in a single session
  const taskBoxes = TASKS.map((t) => h('input', { type: 'checkbox', value: t.id, checked: t.id === 'naming' }));
  const tasks = h(
    'fieldset',
    { class: 'field task-checks' },
    h('legend', {}, 'Tasks'),
    TASKS.map((t, i) => h('label', { class: 'check' }, taskBoxes[i], ` ${t.section === '—' ? '' : `${t.section} · `}${t.label}`)),
    h('small', { class: 'muted' }, 'Tick one or more: the student does them one after another in the same session.'),
  );
  const pace = h('input', { type: 'checkbox', checked: true });
  const smile = h('input', { type: 'checkbox', checked: true });
  const message = h('p', { class: 'note', role: 'status' }, flash ?? '');
  const backends = config.backends ?? {};
  const backend = backends[lab?.session?.backend] ? lab.session.backend : backends.vertex ? 'vertex' : 'gemini';
  const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint ? h('small', { class: 'muted' }, hint) : null);

  const create = async (e) => {
    e.preventDefault();
    const taskIds = taskBoxes.filter((b) => b.checked).map((b) => b.value);
    if (!taskIds.length) {
      message.textContent = 'Tick at least one task.';
      return;
    }
    try {
      await api('/api/class/assignments', {
        method: 'POST',
        body: {
          title: title.value,
          instructions: instructions.value,
          setup: { profile: profiles[patient.value], avatarMode: avatar.value, taskIds, taskId: taskIds[0], backend, model: lab?.session?.model ?? null, coach: { pace: pace.checked, face: smile.checked } },
        },
      });
      renderAssignments('Assignment created: your students see it the next time they open their link.').catch(failed);
    } catch (err) {
      message.textContent = err.message;
    }
  };
  const toggle = async (a) => {
    await api(`/api/class/assignments/${a.id}`, { method: 'POST', body: { archived: !a.archived } });
    renderAssignments(a.archived ? `“${a.title}” is open to students again.` : `“${a.title}” is archived: students no longer see it.`).catch(failed);
  };
  const taskLabel = (id) => TASKS.find((t) => t.id === id)?.label ?? id;
  const taskLabels = (setup) => (setup.taskIds?.length ? setup.taskIds : [setup.taskId]).map(taskLabel).join(' + ');
  fill(
    main,
    h(
      'div',
      { class: 'class-inner' },
      h('div', { class: 'class-head' }, h('h2', {}, 'Assignments'), h('p', { class: 'muted' }, 'What students practise: the patient, the avatar, the task and the tips they see. Students see every assignment that is not archived.')),
      h(
        'form',
        { class: 'card assignment-form', onsubmit: create },
        h('h3', {}, 'New assignment'),
        field('Title', title),
        field('Instructions for students', instructions),
        h('div', { class: 'form-grid' }, field('Patient', patient, 'As edited in the lab in this browser'), field('Avatar', avatar)),
        tasks,
        h('div', { class: 'row' }, h('label', { class: 'check' }, pace, ' Tip when they speak too fast'), h('label', { class: 'check' }, smile, ' Positive tip when they smile')),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'submit' }, 'Create assignment')),
        message,
      ),
      assignments.length
        ? assignments.map((a) =>
            h(
              'article',
              { class: `card assignment ${a.archived ? 'archived' : ''}` },
              h(
                'div',
                { class: 'assignment-head' },
                h('div', {}, h('h3', {}, a.title, a.archived ? h('span', { class: 'chip-status' }, 'Archived') : null), h('p', { class: 'muted' }, [a.setup.profile?.name, taskLabels(a.setup), AVATARS[a.setup.avatarMode] ?? a.setup.avatarMode, `created ${when(a.createdAt)}`].join(' · '))),
                button(a.archived ? 'Restore' : 'Archive', () => toggle(a)),
              ),
              a.instructions ? h('p', { class: 'brief-text' }, a.instructions) : null,
            ),
          )
        : note('No assignments yet: create one, and your students can start practising.'),
    ),
  );
}

route();
