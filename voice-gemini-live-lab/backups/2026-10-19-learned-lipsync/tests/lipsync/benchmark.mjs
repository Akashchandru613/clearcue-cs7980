// Lip-sync benchmark against speech with known word timings.
//
//   node tests/lipsync/benchmark.mjs <corpus-dir> [--lag=<chunks>] [--lookahead=<s>] [--voice=<name>] [--sentences=20-29] [--verbose]
//
// The corpus comes from scripts/make-lipsync-corpus.sh (macOS speech synthesis,
// which reports when each word starts). Each clip is streamed like Gemini Live:
// 160 ms chunks in real time, played after the app's lookahead (150 ms, or
// --lookahead=<s>), with the transcript arriving phrase by phrase together with
// the audio of the phrase's first word (shifted by --lag chunks). It reports:
//   • word timing: error of each aligned word start, for the final alignment and
//     for what was on screen while the audio played;
//   • lip closures: words starting with m/b/p should show closed lips at their
//     start; other words should not show closed lips.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { LipSyncTimeline } from '../../public/js/lipsync.js';
import { readWav } from './wav.mjs';

const CHUNK_S = 0.16;

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');

/** Longest-common-subsequence pairing of two word lists (by normalised text). */
function pairWords(a, b) {
  const n = a.length;
  const m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (L[i + 1][j] >= L[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** Split a transcript into Gemini-like pieces: at punctuation, at most 4 words each. */
function phrases(text) {
  const out = [];
  let cur = '';
  let words = 0;
  for (const tok of text.match(/\S+\s*/g) ?? []) {
    cur += tok;
    words++;
    if (/[.,!?;:]\s*$/.test(tok) || words >= 4) {
      out.push(cur);
      cur = '';
      words = 0;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function runClip({ samples, rate, text, wordStarts, lag = 0, useTranscript = true, lookahead = 0.15 }) {
  const tl = new LipSyncTimeline({ sampleRate: rate, align: process.env.LIPSYNC_ALIGN ? JSON.parse(process.env.LIPSYNC_ALIGN) : {} });
  tl.useTranscript = useTranscript;
  const chunk = Math.round(rate * CHUNK_S);
  const nChunks = Math.ceil(samples.length / chunk);
  // which chunk each phrase arrives with: the one holding its first word's start (+ lag)
  const pieces = phrases(text);
  let w = 0;
  const arrivals = pieces.map((p) => {
    const first = wordStarts[Math.min(w, wordStarts.length - 1)] ?? 0;
    w += (p.match(/\S+/g) ?? []).length;
    return Math.max(0, Math.floor(first / CHUNK_S) + lag);
  });
  const shown = new Map(); // frame → label/visemes on screen when it played
  let frozen = 0;
  const freeze = (until) => {
    for (; frozen < tl.frames.length && tl.frames[frozen].t < until; frozen++) {
      const f = tl.frames[frozen];
      shown.set(f, { label: f.label, sample: tl.sample(f.t, { lead: 0 }) });
    }
  };
  for (let k = 0; k < nChunks + 2; k++) {
    // everything heard before chunk k arrived was shown with the state after chunk k-1
    freeze(k * CHUNK_S - lookahead);
    pieces.forEach((p, i) => arrivals[i] === k && tl.addText(p));
    if (k < nChunks) tl.push(samples.subarray(k * chunk, (k + 1) * chunk), k * CHUNK_S, rate);
    if (k === nChunks - 1) tl.endTurn();
  }
  freeze(Infinity);
  return { tl, shown };
}

/** First frame of each transcript word, from labels (final or as shown). */
function alignedStarts(tl, labelOf) {
  const starts = new Map();
  for (const f of tl.frames) {
    const label = labelOf(f);
    if (label == null || label < 0) continue;
    const word = tl.phones[label].word;
    if (!starts.has(word)) starts.set(word, f.t - 0.005);
  }
  return starts;
}

function stats(errors) {
  const s = errors.map(Math.abs).sort((a, b) => a - b);
  const q = (p) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] * 1000 : NaN);
  return { n: s.length, median: q(0.5), p90: q(0.9), within50: s.filter((e) => e <= 0.05).length / Math.max(1, s.length) };
}

export function evaluateCorpus(dir, { lag = 0, voice = null, verbose = false, useTranscript = true, sentences: only = null, lookahead = 0.15 } = {}) {
  const sentences = readFileSync(path.join(dir, 'sentences.txt'), 'utf8').split('\n').filter(Boolean);
  const files = readdirSync(dir).filter((f) => f.endsWith('.wav') && (!voice || f.includes(`-${voice}.`))).sort();
  const res = { final: [], shown: [], missing: 0, words: 0, closureHits: 0, closureWords: 0, falseClosures: 0, otherWords: 0, perVoice: {} };
  for (const file of files) {
    const base = file.replace(/\.wav$/, '');
    const idx = Number(base.slice(0, 2));
    if (only && !only.has(idx)) continue;
    const v = base.slice(3);
    const marks = JSON.parse(readFileSync(path.join(dir, `${base}.marks.json`), 'utf8'));
    const { samples, rate } = readWav(path.join(dir, file));
    const gt = marks.marks.filter((m) => m.kind === 'range').map((m) => ({ text: m.text, t: m.samplesSoFar / marks.rate }));
    const text = sentences[idx];
    const { tl, shown } = runClip({ samples, rate, text, wordStarts: gt.map((g) => g.t), lag, useTranscript, lookahead });
    const pv = (res.perVoice[v] ??= { final: [], shown: [] });
    const pairs = pairWords(tl.words.map((x) => norm(x.text)), gt.map((g) => norm(g.text)));
    const finalStarts = alignedStarts(tl, (f) => f.label);
    const shownStarts = alignedStarts(tl, (f) => shown.get(f)?.label);
    const lines = [];
    for (const [wi, gi] of pairs) {
      res.words++;
      const truth = gt[gi].t;
      const fs = finalStarts.get(wi);
      const ss = shownStarts.get(wi);
      if (fs == null) res.missing++;
      else {
        res.final.push(fs - truth);
        pv.final.push(fs - truth);
      }
      if (ss != null) {
        res.shown.push(ss - truth);
        pv.shown.push(ss - truth);
      }
      // closures shown around the word start (m/b/p words) or anywhere in the first 120 ms (others)
      const first = tl.words[wi].phones[0];
      const closedNear = (t0, t1) => tl.frames.some((f) => f.t >= t0 && f.t <= t1 && (shown.get(f)?.sample?.visemes.pp ?? 0) > 0.6);
      const end = gi + 1 < gt.length ? gt[gi + 1].t : truth + 0.4;
      if (['M', 'B', 'P'].includes(first)) {
        res.closureWords++;
        if (closedNear(truth - 0.06, truth + 0.1)) res.closureHits++;
      } else if (!tl.words[wi].phones.some((p) => ['M', 'B', 'P'].includes(p)) && !(tl.words[wi + 1]?.phones[0] in { M: 1, B: 1, P: 1 })) {
        res.otherWords++;
        if (closedNear(truth + 0.02, Math.min(end - 0.04, truth + 0.3))) res.falseClosures++;
      }
      lines.push(`${tl.words[wi].text}:${fs == null ? '—' : Math.round((fs - truth) * 1000)}`);
    }
    if (verbose) console.log(`${base.padEnd(14)} ${lines.join(' ')}`);
  }
  return res;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir || !existsSync(path.join(dir, 'sentences.txt'))) {
    console.error('usage: node tests/lipsync/benchmark.mjs <corpus-dir> [--lag=N] [--lookahead=0.15] [--voice=Name] [--sentences=20-29] [--verbose] [--audio-only]');
    process.exit(2);
  }
  const opt = Object.fromEntries(process.argv.slice(3).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
  const t0 = performance.now();
  let only = null;
  if (opt.sentences) {
    only = new Set();
    for (const part of String(opt.sentences).split(',')) {
      const [a, b] = part.split('-').map(Number);
      for (let i = a; i <= (b ?? a); i++) only.add(i);
    }
  }
  const res = evaluateCorpus(dir, { lag: Number(opt.lag ?? 0), voice: opt.voice ?? null, verbose: Boolean(opt.verbose), useTranscript: !opt['audio-only'], sentences: only, lookahead: Number(opt.lookahead ?? 0.15) });
  const fmt = (s) => `median ${s.median.toFixed(0)} ms, p90 ${s.p90.toFixed(0)} ms, ≤50 ms ${(s.within50 * 100).toFixed(0)}%`;
  for (const [v, r] of Object.entries(res.perVoice)) console.log(`${v.padEnd(9)} final: ${fmt(stats(r.final))} | shown: ${fmt(stats(r.shown))}`);
  console.log(`\nALL      final: ${fmt(stats(res.final))} | shown: ${fmt(stats(res.shown))} | unaligned words ${res.missing}/${res.words}`);
  console.log(`closures: m/b/p words closed ${res.closureHits}/${res.closureWords} (${((res.closureHits / res.closureWords) * 100).toFixed(0)}%), false closures ${res.falseClosures}/${res.otherWords} (${((res.falseClosures / res.otherWords) * 100).toFixed(0)}%)`);
  console.log(`(${((performance.now() - t0) / 1000).toFixed(1)} s)`);
}
