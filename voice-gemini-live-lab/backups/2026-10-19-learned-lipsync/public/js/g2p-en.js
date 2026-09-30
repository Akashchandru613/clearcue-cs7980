// English text → phonemes (ARPAbet), small enough to run per transcript chunk.
//
// Used by lip sync: Gemini's output transcription says *what* is being said, so
// the mouth can close for "m", "b" and "p" but not for "n", "d" or "t", round for
// "w" and "oo", and so on. Consonants are what lip-readers see, and English
// spells them regularly; vowels are irregular, so the lip sync also checks
// vowels against the audio. A lexicon covers common irregular words, and
// letter-to-sound rules handle the rest.

export const VOWEL_PHONES = new Set(['AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'EH', 'ER', 'EY', 'IH', 'IY', 'OW', 'OY', 'UH', 'UW']);

// Common words whose spelling the rules below get wrong (or that are too frequent to risk).
const LEXICON = {
  a: 'AH', an: 'AE N', the: 'DH AH', of: 'AH V', to: 'T UW', too: 'T UW', two: 'T UW', do: 'D UW', does: 'D AH Z', done: 'D AH N',
  you: 'Y UW', your: 'Y AO R', youre: 'Y AO R', yours: 'Y AO R Z', who: 'HH UW', whom: 'HH UW M', whose: 'HH UW Z', whole: 'HH OW L',
  what: 'W AH T', was: 'W AH Z', were: 'W ER', are: 'AA R', is: 'IH Z', his: 'HH IH Z', has: 'HH AE Z', have: 'HH AE V', as: 'AE Z',
  said: 'S EH D', says: 'S EH Z', one: 'W AH N', once: 'W AH N S', none: 'N AH N', some: 'S AH M', come: 'K AH M', comes: 'K AH M Z',
  love: 'L AH V', above: 'AH B AH V', other: 'AH DH ER', mother: 'M AH DH ER', brother: 'B R AH DH ER', another: 'AH N AH DH ER',
  nothing: 'N AH TH IH NG', money: 'M AH N IY', month: 'M AH N TH', front: 'F R AH N T', son: 'S AH N', ton: 'T AH N', won: 'W AH N',
  eye: 'AY', eyes: 'AY Z', i: 'AY', im: 'AY M', ive: 'AY V', ill: 'IH L', id: 'AY D', buy: 'B AY', by: 'B AY', bye: 'B AY', my: 'M AY',
  they: 'DH EY', them: 'DH EH M', their: 'DH EH R', there: 'DH EH R', theyre: 'DH EH R', these: 'DH IY Z', those: 'DH OW Z',
  this: 'DH IH S', that: 'DH AE T', than: 'DH AE N', then: 'DH EH N', thus: 'DH AH S', with: 'W IH DH', without: 'W IH DH AW T',
  where: 'W EH R', here: 'HH IH R', hear: 'HH IH R', been: 'B IH N', through: 'TH R UW', though: 'DH OW', although: 'AO L DH OW',
  thought: 'TH AO T', enough: 'IH N AH F', tough: 'T AH F', rough: 'R AH F', laugh: 'L AE F', cough: 'K AO F',
  could: 'K UH D', would: 'W UH D', should: 'SH UH D', couldnt: 'K UH D AH N T', wouldnt: 'W UH D AH N T', shouldnt: 'SH UH D AH N T',
  people: 'P IY P AH L', water: 'W AO T ER', word: 'W ER D', words: 'W ER D Z', work: 'W ER K', world: 'W ER L D', worse: 'W ER S',
  friend: 'F R EH N D', friends: 'F R EH N D Z', many: 'M EH N IY', any: 'EH N IY', again: 'AH G EH N', against: 'AH G EH N S T',
  sure: 'SH UH R', sugar: 'SH UH G ER', woman: 'W UH M AH N', women: 'W IH M AH N', busy: 'B IH Z IY', eight: 'EY T',
  great: 'G R EY T', break: 'B R EY K', heart: 'HH AA R T', hour: 'AW ER', honest: 'AA N AH S T', know: 'N OW', knew: 'N UW',
  write: 'R AY T', listen: 'L IH S AH N', often: 'AO F AH N', answer: 'AE N S ER', walk: 'W AO K', talk: 'T AO K', half: 'HH AE F',
  dont: 'D OW N T', doesnt: 'D AH Z AH N T', didnt: 'D IH D AH N T', isnt: 'IH Z AH N T', wasnt: 'W AH Z AH N T', cant: 'K AE N T',
  wont: 'W OW N T', its: 'IH T S', thats: 'DH AE T S', whats: 'W AH T S', lets: 'L EH T S', theres: 'DH EH R Z', hes: 'HH IY Z',
  shes: 'SH IY Z', weve: 'W IY V', youve: 'Y UW V', ok: 'OW K EY', okay: 'OW K EY', hello: 'HH AH L OW', hi: 'HH AY',
  yes: 'Y EH S', no: 'N OW', oh: 'OW', ah: 'AA', uh: 'AH', um: 'AH M', umm: 'AH M', hmm: 'HH M', mm: 'M', mhm: 'M HH M', er: 'ER',
  today: 'T AH D EY', tomorrow: 'T AH M AA R OW', yesterday: 'Y EH S T ER D EY', want: 'W AA N T', wash: 'W AA SH', watch: 'W AA CH',
  put: 'P UH T', push: 'P UH SH', pull: 'P UH L', full: 'F UH L', book: 'B UH K', look: 'L UH K', good: 'G UH D', foot: 'F UH T',
  door: 'D AO R', floor: 'F L AO R', blood: 'B L AH D', move: 'M UW V', lose: 'L UW Z', shoe: 'SH UW', shoes: 'SH UW Z',
  give: 'G IH V', live: 'L IH V', gone: 'G AO N', get: 'G EH T', girl: 'G ER L', begin: 'B IH G IH N', together: 'T AH G EH DH ER',
  finger: 'F IH NG G ER', singer: 'S IH NG ER', anger: 'AE NG G ER', hungry: 'HH AH NG G R IY', longer: 'L AO NG G ER', younger: 'Y AH NG G ER',
  young: 'Y AH NG', country: 'K AH N T R IY', trouble: 'T R AH B AH L', double: 'D AH B AH L', touch: 'T AH CH', couple: 'K AH P AH L',
  four: 'F AO R', pour: 'P AO R', course: 'K AO R S', group: 'G R UW P', soup: 'S UW P', head: 'HH EH D', bread: 'B R EH D',
  dead: 'D EH D', ready: 'R EH D IY', already: 'AO L R EH D IY', heavy: 'HH EH V IY', breakfast: 'B R EH K F AH S T', weather: 'W EH DH ER',
  instead: 'IH N S T EH D', health: 'HH EH L TH', learn: 'L ER N', early: 'ER L IY', heard: 'HH ER D', bear: 'B EH R', wear: 'W EH R',
  every: 'EH V R IY', very: 'V EH R IY', family: 'F AE M AH L IY', father: 'F AA DH ER', maria: 'M AH R IY AH', doctor: 'D AA K T ER',
  picture: 'P IH K CH ER', minute: 'M IH N AH T', minutes: 'M IH N AH T S', apple: 'AE P AH L', apples: 'AE P AH L Z', little: 'L IH T AH L',
  tiger: 'T AY G ER', bought: 'B AO T', brought: 'B R AO T', daughter: 'D AO T ER', because: 'B IH K AH Z', also: 'AO L S OW',
  always: 'AO L W EY Z', almost: 'AO L M OW S T', eat: 'IY T', idea: 'AY D IY AH', orange: 'AO R AH N JH',
  sometimes: 'S AH M T AY M Z', something: 'S AH M TH IH NG', someone: 'S AH M W AH N', everyone: 'EH V R IY W AH N',
  everything: 'EH V R IY TH IH NG', anything: 'EH N IY TH IH NG', anyone: 'EH N IY W AH N', having: 'HH AE V IH NG', being: 'B IY IH NG',
  going: 'G OW IH NG', doing: 'D UW IH NG', seeing: 'S IY IH NG', saying: 'S EY IH NG', trying: 'T R AY IH NG', crying: 'K R AY IH NG',
  patient: 'P EY SH AH N T', speech: 'S P IY CH', therapy: 'TH EH R AH P IY', therapist: 'TH EH R AH P IH S T', stroke: 'S T R OW K',
  remember: 'R IH M EH M B ER', difficult: 'D IH F AH K AH L T', hospital: 'HH AA S P IH T AH L', husband: 'HH AH Z B AH N D',
  wife: 'W AY F', children: 'CH IH L D R AH N', child: 'CH AY L D', kind: 'K AY N D', find: 'F AY N D', mind: 'M AY N D', behind: 'B IH HH AY N D',
  old: 'OW L D', cold: 'K OW L D', hold: 'HH OW L D', told: 'T OW L D', both: 'B OW TH', most: 'M OW S T', only: 'OW N L IY',
  english: 'IH NG G L IH SH', spanish: 'S P AE N IH SH', mexico: 'M EH K S IH K OW', ocean: 'OW SH AH N', special: 'S P EH SH AH L',
  bed: 'B EH D', blue: 'B L UW', true: 'T R UW', new: 'N UW', few: 'F Y UW', view: 'V Y UW', music: 'M Y UW Z IH K', use: 'Y UW Z',
  usually: 'Y UW ZH AH W AH L IY', able: 'EY B AH L', table: 'T EY B AH L', lady: 'L EY D IY', baby: 'B EY B IY', paper: 'P EY P ER',
  open: 'OW P AH N', over: 'OW V ER', even: 'IY V AH N', never: 'N EH V ER', seven: 'S EH V AH N', river: 'R IH V ER', city: 'S IH T IY',
  body: 'B AA D IY', lemon: 'L EH M AH N', cabin: 'K AE B AH N', dinner: 'D IH N ER', letter: 'L EH T ER', ladder: 'L AE D ER',
  happy: 'HH AE P IY', hammer: 'HH AE M ER', rubber: 'R AH B ER', lucky: 'L AH K IY', mama: 'M AA M AH', papa: 'P AA P AH',
  market: 'M AA R K AH T', sea: 'S IY', deep: 'D IY P', fish: 'F IH SH', five: 'F AY V', swim: 'S W IH M', right: 'R AY T',
  car: 'K AA R', dog: 'D AO G', cat: 'K AE T', house: 'HH AW S', home: 'HH OW M', fine: 'F AY N', well: 'W EH L',
  pretty: 'P R IH T IY', sorry: 'S AA R IY', thank: 'TH AE NG K', thanks: 'TH AE NG K S', please: 'P L IY Z', name: 'N EY M',
  how: 'HH AW', now: 'N AW', cow: 'K AW', wow: 'W AW', allow: 'AH L AW', down: 'D AW N', town: 'T AW N', brown: 'B R AW N',
  frown: 'F R AW N', crown: 'K R AW N', clown: 'K L AW N', giant: 'JH AY AH N T', magic: 'M AE JH IH K', pleasure: 'P L EH ZH ER',
  measure: 'M EH ZH ER', treasure: 'T R EH ZH ER', beautiful: 'B Y UW T AH F AH L', beauty: 'B Y UW T IY', smooth: 'S M UW DH',
  zero: 'Z IH R OW', eleven: 'IH L EH V AH N', fourteen: 'F AO R T IY N', nineteen: 'N AY N T IY N', ninety: 'N AY N T IY',
  hundred: 'HH AH N D R AH D', thousand: 'TH AW Z AH N D', banana: 'B AH N AE N AH', potato: 'P AH T EY T OW', tomato: 'T AH M EY T OW',
  computer: 'K AH M P Y UW T ER',
};

const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** 0–9999 → words; longer digit strings are read digit by digit. */
export function numberToWords(digits) {
  const n = Number(digits);
  if (!/^\d+$/.test(digits) || digits.length > 4) return [...digits].map((d) => DIGITS[d] ?? '').join(' ');
  const under100 = (x) => (x < 10 ? DIGITS[x] : x < 20 ? TEENS[x - 10] : `${TENS[Math.floor(x / 10)]}${x % 10 ? ` ${DIGITS[x % 10]}` : ''}`);
  const under1000 = (x) => {
    const h = Math.floor(x / 100);
    const r = x % 100;
    return [h ? `${DIGITS[h]} hundred` : '', r || !h ? under100(r) : ''].filter(Boolean).join(' ');
  };
  if (n < 1000) return under1000(n);
  if (n >= 1100 && n < 2000 && n % 100) return `${under100(Math.floor(n / 100))} ${under100(n % 100)}`; // years like 1985
  return `${DIGITS[Math.floor(n / 1000)]} thousand${n % 1000 ? ` ${under1000(n % 1000)}` : ''}`;
}

const isV = (c) => c != null && 'aeiouy'.includes(c);
const isC = (c) => c != null && /[a-z]/.test(c) && !'aeiou'.includes(c);
const VOICELESS = new Set(['P', 'T', 'K', 'F', 'TH', 'S', 'SH', 'CH', 'HH']);
const SIBILANT = new Set(['S', 'Z', 'SH', 'ZH', 'CH', 'JH']);

/** Letter-to-sound rules for one lowercase word (letters only). */
export function spell(word) {
  const w = word;
  const out = [];
  const n = w.length;
  // Silent final e: "make", "time", "rose" (not "the", "be", "he").
  const silentE = n > 2 && w[n - 1] === 'e' && !isV(w[n - 2]) || (n > 3 && /e[sd]$/.test(w) && isC(w[n - 3]) && isV(w[n - 4]) && !/[aeiou]{2}/.test(w.slice(n - 5, n - 3)));
  const magicEnd = silentE ? (w[n - 1] === 'e' ? n - 1 : n - 2) : -1; // index of the silent e
  let syllable = 0;
  let i = 0;
  const at = (s, k = i) => w.startsWith(s, k);
  const push = (...p) => out.push(...p);

  while (i < n) {
    const c = w[i];
    const next = w[i + 1];
    const prev = w[i - 1];
    // ---- suffixes
    if (i === n - 3 && at('ing') && n > 4) { push('IH', 'NG'); i += 3; continue; }
    if (i === n - 2 && at('ed') && n > 3 && !isV(prev)) {
      const last = out[out.length - 1];
      if (last === 'T' || last === 'D') push('IH', 'D');
      else push(VOICELESS.has(last) ? 'T' : 'D');
      i += 2;
      continue;
    }
    if (i === n - 2 && at('es') && n > 3 && SIBILANT.has(out[out.length - 1])) { push('IH', 'Z'); i += 2; continue; }
    if (i === n - 1 && c === 's' && n > 2 && prev !== 's' && prev !== 'u' && prev !== 'i') {
      push(VOICELESS.has(out[out.length - 1]) ? 'S' : 'Z');
      i++;
      continue;
    }
    if (at('tion') || at('sion') || at('cian') || at('ssion')) {
      if (at('sion') && isV(prev)) push('ZH');
      else push('SH');
      push('AH', 'N');
      i += at('ssion') ? 5 : 4;
      continue;
    }
    if (at('tial') || at('cial')) { push('SH', 'AH', 'L'); i += 4; continue; }
    if (at('tient')) { push('SH', 'AH', 'N', 'T'); i += 5; continue; }
    if (at('cious') || at('tious')) { push('SH', 'AH', 'S'); i += 5; continue; }
    if (at('ture')) { push('CH', 'ER'); i += 4; continue; }
    if (at('sure') && i > 0) { push(isV(prev) ? 'ZH' : 'SH', 'ER'); i += 4; continue; }
    if (i === n - 2 && at('le') && isC(prev)) { push('AH', 'L'); i += 2; continue; }
    if (i === n - 3 && at('les') && isC(prev)) { push('AH', 'L', 'Z'); i += 3; continue; }
    if (i === n - 3 && at('led') && isC(prev)) { push('AH', 'L', 'D'); i += 3; continue; }
    if (i === n - 2 && at('ly') && n > 4) { push('L', 'IY'); i += 2; continue; }
    if (at('ful') && i > 1 && i >= n - 4) { push('F', 'AH', 'L'); i += 3; continue; }
    if (at('ous') && i >= n - 4) { push('AH', 'S'); i += 3; continue; }

    // ---- consonants
    if (at('tch')) { push('CH'); i += 3; continue; }
    if (at('sch')) { push('S', 'K'); i += 3; continue; }
    if (at('chr')) { push('K', 'R'); i += 3; continue; }
    if (at('ch')) { push('CH'); i += 2; continue; }
    if (at('ck')) { push('K'); i += 2; continue; }
    if (at('ph')) { push('F'); i += 2; continue; }
    if (at('sh')) { push('SH'); i += 2; continue; }
    if (at('th')) { push(at('ther', i) && i > 0 && isV(prev) ? 'DH' : i === n - 3 && at('the') ? 'DH' : 'TH'); i += 2; continue; }
    if (at('wh')) { push('W'); i += 2; continue; }
    if (i === 0 && at('wr')) { push('R'); i += 2; continue; }
    if (i === 0 && (at('kn') || at('gn') || at('pn'))) { push('N'); i += 2; continue; }
    if (i === 0 && at('ps')) { push('S'); i += 2; continue; }
    if (at('gn') && i >= n - 3) { push('N'); i += 2; continue; }
    if (at('mb') && i === n - 2) { push('M'); i += 2; continue; }
    if (at('dge')) { push('JH'); i += 3; if (i === n) break; continue; }
    if (at('ng')) {
      // "change", "hinge", "danger": a soft g after n
      const soft = w[i + 2] === 'e' && (i + 3 === n || /^[sdr]$/.test(w[i + 3] ?? '') && i + 4 >= n);
      push(...(soft ? ['N', 'JH'] : ['NG']));
      i += soft && i + 3 === n ? 3 : 2;
      continue;
    }
    if (at('nk')) { push('NG', 'K'); i += 2; continue; }
    if (at('qu')) { push('K', 'W'); i += 2; continue; }
    if (at('gh')) {
      if (i === 0) push('G');
      i += 2;
      continue;
    }
    if (c === 'x') { push(...(i === 0 ? ['Z'] : ['K', 'S'])); i++; continue; }
    if (c === 'c') {
      if (next === 'c' && 'eiy'.includes(w[i + 2] ?? '')) { push('K', 'S'); i += 2; continue; }
      if (next === 'c') { push('K'); i += 2; continue; }
      push(next && 'eiy'.includes(next) ? 'S' : 'K');
      i++;
      continue;
    }
    if (c === 'g') {
      if (next === 'g') { push('G'); i += 2; continue; }
      const soft = (next === 'e' && (i + 1 === magicEnd || i + 2 === n || w[i + 2] === 's' && i + 3 === n || isV(prev) && w[i + 2] === 'n' && i < 2) ) ||
        next === 'y' || (next === 'i' && /^(c|n|o)/.test(w.slice(i + 2)) && i > 0) || (prev === 'n' && next === 'e');
      push(soft ? 'JH' : 'G');
      i++;
      continue;
    }
    if (c === 's') {
      if (next === 's') { push('S'); i += 2; continue; }
      push(isV(prev) && isV(next) && next !== 'y' ? 'Z' : 'S');
      i++;
      continue;
    }
    if (c === 'h') {
      if (isV(next)) push('HH');
      i++;
      continue;
    }
    if (c === 'y' && (i === 0 || isV(prev)) && isV(next)) { push('Y'); i++; continue; }
    if (c === 'w') {
      if (isV(next) || i === 0) {
        push('W');
        if (at('war')) { push('AO', 'R'); i += 3; syllable++; continue; }
        if (at('wor') && i + 3 < n) { push('ER'); i += 3; syllable++; continue; }
        if (at('wa') && !'yir'.includes(w[i + 2] ?? '')) { push('AA'); i += 2; syllable++; continue; }
      }
      i++;
      continue;
    }
    if (c === 'l' && at('alk', i - 1)) { i++; continue; } // walk, talk
    if (c === 'l' && at('ould', i - 3)) { i++; continue; }
    if (isC(c) && c !== 'y') {
      const map = { b: 'B', d: 'D', f: 'F', j: 'JH', k: 'K', l: 'L', m: 'M', n: 'N', p: 'P', r: 'R', t: 'T', v: 'V', z: 'Z' };
      if (map[c]) push(map[c]);
      i += next === c ? 2 : 1; // doubled consonants
      continue;
    }

    // ---- vowels
    const rest = w.slice(i);
    const vowelRules = [
      ['eau', ['OW']], ['ought', ['AO', 'T']], ['ough', ['OW']], ['augh', ['AO']], ['eigh', ['EY']], ['igh', ['AY']],
      ['air', ['EH', 'R']], ['are', i + 3 === n ? ['EH', 'R'] : null], ['ear', ['IH', 'R']], ['eer', ['IH', 'R']],
      ['ere', i + 3 === n ? ['IH', 'R'] : null], ['ire', i + 3 >= n - 1 ? ['AY', 'ER'] : null], ['ore', ['AO', 'R']], ['oor', ['AO', 'R']],
      ['our', ['AW', 'ER']], ['ure', i > 0 ? ['Y', 'UH', 'R'] : null], ['all', ['AO', 'L']], ['alm', ['AA', 'M']],
      ['ar', ['AA', 'R']], ['er', ['ER']], ['ir', ['ER']], ['ur', ['ER']], ['or', ['AO', 'R']],
      ['ee', ['IY']], ['ea', ['IY']], ['ei', prev === 'c' ? ['IY'] : ['EY']], ['ey', i + 2 === n ? ['IY'] : ['EY']],
      ['ie', i + 2 === n ? (n <= 4 ? ['AY'] : ['IY']) : ['IY']], ['oo', next === 'o' && w[i + 2] === 'k' ? ['UH'] : ['UW']],
      ['ou', ['AW']], ['ow', i + 2 === n || w[i + 2] === 'n' ? ['OW'] : ['AW']], ['oa', ['OW']], ['oe', i + 2 === n ? ['OW'] : null],
      ['oi', ['OY']], ['oy', ['OY']], ['au', ['AO']], ['aw', ['AO']], ['ai', ['EY']], ['ay', ['EY']], ['ew', ['UW']], ['ue', ['UW']],
      ['ui', ['UW']], ['eu', ['UW']],
    ];
    let matched = false;
    for (const [pat, phones] of vowelRules) {
      if (phones && rest.startsWith(pat)) {
        // "r"-vowels need a following non-vowel ("are" and "ire" are handled above)
        if (/^(ar|er|ir|ur|or)$/.test(pat) && (isV(w[i + 2]) && w[i + 2] !== 'y') && !(i + 3 === n && w[i + 2] === 'e')) continue;
        push(...phones);
        i += pat.length;
        if (i === magicEnd) i++; // "are", "ore": the e is part of the vowel
        matched = true;
        syllable++;
        break;
      }
    }
    if (matched) continue;
    if (i === magicEnd) { i++; continue; } // silent e
    if (c === 'e' && i === n - 1 && n > 2) { i++; continue; }
    // single vowel letters
    const after = w.slice(i + 1);
    const cons = /^[b-df-hj-np-tv-xz]*/.exec(after)[0];
    const magic = magicEnd > i && cons.length === 1 && i + 1 + cons.length === magicEnd;
    const open = cons.length === 1 && isV(after[1]) && !magic;
    const final = i === n - 1;
    const unstressed = syllable > 0;
    const beforeShun = /^(sion|tion|cian)/.test(after.slice(cons.length - 1)) || /^(sion|tion|cian)/.test(after);
    let v;
    if (c === 'a' && at('ange') && (i + 4 === n || /^[sdr]$/.test(w[i + 4]))) v = 'EY'; // change, strange, danger
    else if (c === 'a') v = magic ? 'EY' : final ? 'AH' : open && i === 0 && n > 3 ? 'AH' : open && !unstressed ? 'EY' : unstressed && (open || /^[nlm]/.test(cons)) ? 'AH' : 'AE';
    else if (c === 'e') v = magic ? 'IY' : final ? 'IY' : unstressed && /^[nlm]/.test(cons) ? 'AH' : 'EH';
    else if (c === 'i') v = magic ? 'AY' : final ? 'IY' : beforeShun ? 'IH' : open && !unstressed ? 'AY' : 'IH';
    else if (c === 'o') v = magic ? 'OW' : final ? 'OW' : open && !unstressed ? 'OW' : unstressed && /^[nm]$/.test(cons) ? 'AH' : 'AA';
    else if (c === 'u') v = magic ? 'UW' : open && !unstressed ? 'UW' : 'AH';
    else if (c === 'y') v = final ? (syllable === 0 ? 'AY' : 'IY') : 'IH';
    push(v);
    syllable++;
    i++;
  }
  // "arrange" → one R
  return out.filter((ph, k) => k === 0 || ph !== out[k - 1] || VOWEL_PHONES.has(ph));
}

export function wordToPhones(raw) {
  const word = raw.toLowerCase().replace(/[’']/g, '').replace(/[^a-z]/g, '');
  if (!word) return [];
  if (LEXICON[word]) return LEXICON[word].split(' ');
  // Plurals and simple suffixes of lexicon words: "words", "mothers", "looked", "looking"
  for (const [suffix, extra] of [['s', null], ['es', null], ['ed', null], ['ing', ['IH', 'NG']], ['ly', ['L', 'IY']]]) {
    const stem = word.slice(0, -suffix.length);
    if (word.endsWith(suffix) && stem.length > 1 && LEXICON[stem]) {
      const base = LEXICON[stem].split(' ');
      const last = base[base.length - 1];
      if (extra) return [...base, ...extra];
      if (suffix === 'ed') return [...base, ...(last === 'T' || last === 'D' ? ['IH', 'D'] : VOICELESS.has(last) ? ['T'] : ['D'])];
      return [...base, ...(SIBILANT.has(last) ? ['IH', 'Z'] : VOICELESS.has(last) ? ['S'] : ['Z'])];
    }
  }
  // Suffixes that do not change the stem's sound: "careful", "sadness", "homeless", "lately"
  for (const [suffix, extra] of [['ful', ['F', 'AH', 'L']], ['ness', ['N', 'AH', 'S']], ['less', ['L', 'AH', 'S']], ['ment', ['M', 'AH', 'N', 'T']], ['ly', ['L', 'IY']]]) {
    const stem = word.slice(0, -suffix.length);
    if (word.endsWith(suffix) && stem.length >= 3 && /[aeiouy]/.test(stem)) return [...wordToPhones(stem), ...extra];
  }
  return spell(word);
}

/**
 * Text → words with phonemes and the pause the punctuation after each word allows.
 * @returns {{ text: string, phones: string[], pause: 0 | 1 | 2 }[]}  pause: 0 none, 1 comma, 2 sentence end
 */
export function textToWords(text) {
  const words = [];
  const re = /(\d+(?:[.,]\d+)?)|([A-Za-zÀ-ÿ’']+)|([.!?;:]+)|([,—–-]+|\.\.\.)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) {
      for (const part of numberToWords(m[1].replace(/[.,]/g, '')).split(' ')) words.push({ text: part, phones: wordToPhones(part), pause: 0 });
    } else if (m[2]) {
      const plain = m[2].normalize('NFD').replace(/[̀-ͯ]/g, '');
      const phones = wordToPhones(plain);
      if (phones.length) words.push({ text: m[2], phones, pause: 0 });
    } else if (words.length) {
      const last = words[words.length - 1];
      last.pause = Math.max(last.pause, m[3] ? 2 : 1);
    }
  }
  return words;
}
