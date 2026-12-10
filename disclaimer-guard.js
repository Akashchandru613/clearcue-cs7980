// Gemini's own medical disclaimer, cut out of the patient's replies at the /live relay.
//
// When a conversation touches health, Gemini sometimes ends a patient reply with its own safety line,
// spoken in the patient's voice: "This information is not medical advice or diagnosis. Please see a
// healthcare professional..." (13 Nov, in a Vidu session; 2 of 21 health questions with Maria's old
// prompt). There is no API setting for it (safety settings only control blocking), so the prompt has
// a stay-in-role rule (0 of 21 with it), and this guard is the backstop: once the reply's transcript
// shows the disclaimer starting, the rest of that reply's audio and transcript is not passed on, to
// the page or to the avatar. Gemini's transcript arrives with or slightly before its audio, so the
// cut usually lands before the disclaimer is heard; at worst its first syllable or two get through.

// Phrases a patient in this simulation would not say, and that start or carry the disclaimer. They are
// matched on the reply with its stutters, pauses and fillers taken out ("n-not... m-medical..." reads as
// "not medical"), because Gemini sometimes speaks the disclaimer in the patient's broken style too.
export const DISCLAIMER_RE = /\b(this information|i (?:cannot|can't|can not|am not able to|'m not able to|am unable to) provide|as an ai\b|(?:(?:this|it) (?:is )?)?not (?:intended as |a substitute for )?(?:professional )?medical\b|medical advice|health ?care (?:professional|provider)s?\b|medical (?:professional|provider)s?\b|see (?:a )?professional|(?:(?:this|it) (?:is )?)?(?:not|no) (?:medical )?advice\b|(?:talk|talking|speak|speaking) (?:to|with) (?:your|a) (?:doctor|physician)|consult (?:a |your )?(?:doctor|physician|health ?care)|seek (?:professional |medical )+(?:help|care|advice|attention))/;

const FILLERS = new Set(['uh', 'um', 'ah', 'er', 'erm', 'hmm', 'mm']);

/** The reply as plain words (lower case, no punctuation, "m-medical" → "medical", no fillers), each with where it starts in the original. */
function plainWords(text) {
  const out = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(text))) {
    let w = m[0].toLowerCase().replace(/[^a-z'-]/g, '').replace(/^['-]+|['-]+$/g, '');
    if (w.includes('-')) w = w.split('-').filter(Boolean).pop() ?? '';
    if (!w || FILLERS.has(w)) continue;
    // a restart ("a... advice", "med... medical") or a repeat is one word, starting at the first attempt
    const prev = out.at(-1);
    if (prev && w.startsWith(prev.w)) prev.w = w;
    else out.push({ w, start: m.index });
  }
  return out;
}

/** Where Gemini's disclaimer starts in this text, or -1. */
export function findDisclaimer(text) {
  const words = plainWords(text);
  let plain = '';
  const at = [];
  for (const { w, start } of words) {
    if (plain) plain += ' ';
    at.push([plain.length, start]);
    plain += w;
  }
  const m = DISCLAIMER_RE.exec(plain);
  if (!m) return -1;
  return at.find(([p]) => p === m.index)?.[1] ?? at.findLast(([p]) => p <= m.index)?.[1] ?? 0;
}

export class DisclaimerGuard {
  constructor() {
    this.reset();
  }

  reset() {
    this.text = ''; // this reply's transcript so far
    this.cut = null; // { removed } once the disclaimer was found
  }

  /**
   * Filter one parsed Gemini server message in place. Returns { forward, found, removed }:
   * forward is false when nothing is left worth passing on; found is { kept } on the message where
   * the disclaimer starts (kept = the reply's transcript before it); removed is the whole removed
   * text, on the message that ends a reply that had one.
   */
  filter(msg) {
    const sc = msg.serverContent;
    if (!sc) return { forward: true, found: null, removed: null };
    let found = null;
    const piece = sc.outputTranscription?.text;
    if (piece != null) {
      if (this.cut) {
        this.cut.removed += piece;
        delete sc.outputTranscription;
      } else {
        const before = this.text;
        this.text += piece;
        const at = findDisclaimer(this.text);
        if (at >= 0) {
          // keep the part of this piece before the disclaimer; earlier pieces have gone out already
          const keepChars = Math.max(0, at - before.length);
          const kept = piece.slice(0, keepChars);
          this.cut = { removed: piece.slice(keepChars) };
          found = { kept: (before + kept).trim() };
          if (kept.trim()) sc.outputTranscription.text = kept;
          else delete sc.outputTranscription;
        }
      }
    }
    if (this.cut && sc.modelTurn?.parts) {
      sc.modelTurn.parts = sc.modelTurn.parts.filter((p) => !/^audio\//.test(p.inlineData?.mimeType ?? ''));
      if (!sc.modelTurn.parts.length) delete sc.modelTurn;
    }
    let removed = null;
    if (sc.turnComplete || sc.interrupted) {
      removed = this.cut ? this.cut.removed.trim() : null;
      this.reset();
    }
    if (!Object.keys(sc).length) delete msg.serverContent;
    return { forward: Object.keys(msg).length > 0, found, removed };
  }
}
