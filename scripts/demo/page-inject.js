// Injected into the app before it loads, by record-demo.mjs. __SETTINGS__ is replaced with the saved settings.
// Provides: a simulated student (microphone with spoken lines, a drawn camera picture), the demo's soundtrack
// (the student's lines + the patient's voice as the page plays it), captions, and the tab recording.
(() => {
  if (!sessionStorage.__set) {
    sessionStorage.__set = 1;
    localStorage.setItem('voice-live-lab:v1', JSON.stringify(__SETTINGS__));
  }
  const log = (window.__demoLog = []);
  const ctx = new AudioContext({ sampleRate: 48000 });

  // ---- the student's microphone: faint room noise + the spoken lines --------------------------------------
  const mic = ctx.createMediaStreamDestination();
  const noise = ctx.createBufferSource();
  const nb = ctx.createBuffer(1, 48000, 48000);
  const nd = nb.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = (Math.random() * 2 - 1) * 0.0015;
  noise.buffer = nb;
  noise.loop = true;
  noise.connect(mic);
  noise.start();

  // ---- the soundtrack: student + patient, gently compressed so both are equally clear --------------------
  const mix = ctx.createMediaStreamDestination();
  const comp = new DynamicsCompressorNode(ctx, { threshold: -20, ratio: 3, attack: 0.005, release: 0.25, knee: 8 });
  const studentBus = new GainNode(ctx, { gain: 0.4 });
  studentBus.connect(comp);
  const patientBus = new GainNode(ctx, { gain: 1 });
  patientBus.connect(comp);
  const patientAn = new AnalyserNode(ctx, { fftSize: 2048 });
  patientBus.connect(patientAn);
  const lvl = new Float32Array(2048);
  window.__patientLevel = () => {
    patientAn.getFloatTimeDomainData(lvl);
    let s = 0;
    for (const v of lvl) s += v * v;
    return Math.sqrt(s / lvl.length);
  };
  let patientMax = 0;
  setInterval(() => (patientMax = Math.max(patientMax, window.__patientLevel())), 100);
  window.__patientMax = () => patientMax;

  let studentUntil = 0;
  window.__say = async (b64) => {
    await ctx.resume();
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const buf = await ctx.decodeAudioData(bytes.buffer);
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.connect(mic);
    s.connect(studentBus);
    s.start();
    studentUntil = performance.now() + buf.duration * 1000;
    return buf.duration;
  };

  // the patient's voice: whatever live stream the page plays (Vidu's RTC voice, an avatar video, HeyGen audio)
  const played = new Set();
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...a) {
    played.add(this);
    return play.apply(this, a);
  };
  const seen = new Set();
  setInterval(() => {
    for (const el of new Set([...document.querySelectorAll('audio, video'), ...played])) {
      if (el.id === 'cameraPreview' || el.__demoSkip || !(el.srcObject instanceof MediaStream)) continue;
      for (const t of el.srcObject.getAudioTracks()) {
        if (seen.has(t.id) || t.readyState === 'ended') continue;
        seen.add(t.id);
        ctx.createMediaStreamSource(new MediaStream([t])).connect(patientBus);
        log.push(`patient audio from ${el.id || el.tagName.toLowerCase()}${el.isConnected ? '' : ' (not in the page)'}`);
      }
    }
  }, 300);

  /** The saved session video, played at the end: its sound (both voices) goes into the soundtrack too. */
  window.__mixElement = (el) => {
    el.__demoSkip = true;
    const stream = el.captureStream();
    const attach = () => {
      const t = stream.getAudioTracks()[0];
      if (!t) return setTimeout(attach, 200);
      ctx.createMediaStreamSource(new MediaStream([t])).connect(comp);
      log.push('saved video sound added');
    };
    attach();
  };

  // ---- the student's camera: a drawn, clearly labelled stand-in (an automated demo has no real student) ---
  const cam = document.createElement('canvas');
  cam.width = 1280;
  cam.height = 720;
  const g = cam.getContext('2d');
  const drawCam = () => {
    // a test can show a real face instead: window.__camVideo (same-origin <video>) and window.__camCrop [x, y, w, h]
    const fv = window.__camVideo;
    if (fv && fv.readyState >= 2) {
      const [x, y, w, h] = window.__camCrop ?? [0, 0, fv.videoWidth, fv.videoHeight];
      const scale = Math.min(1280 / w, 720 / h);
      g.fillStyle = '#000';
      g.fillRect(0, 0, 1280, 720);
      g.drawImage(fv, x, y, w, h, (1280 - w * scale) / 2, (720 - h * scale) / 2, w * scale, h * scale);
      return;
    }
    const t = performance.now() / 1000;
    const grad = g.createLinearGradient(0, 0, 0, 720);
    grad.addColorStop(0, '#dfe7ee');
    grad.addColorStop(1, '#b9c7d4');
    g.fillStyle = grad;
    g.fillRect(0, 0, 1280, 720);
    const sway = Math.sin(t * 0.8) * 6;
    const talking = performance.now() < studentUntil;
    // shoulders and head
    g.fillStyle = '#5b6f84';
    g.beginPath();
    g.ellipse(640 + sway * 0.5, 760, 330, 230, 0, Math.PI, 0);
    g.fill();
    g.fillStyle = '#7d91a6';
    g.beginPath();
    g.arc(640 + sway, 330 + Math.sin(t * 1.3) * 3, 120, 0, Math.PI * 2);
    g.fill();
    if (talking) {
      g.strokeStyle = 'rgba(36,107,143,0.85)';
      g.lineWidth = 8;
      g.beginPath();
      g.arc(640 + sway, 330, 140 + Math.sin(t * 14) * 6, 0, Math.PI * 2);
      g.stroke();
    }
    g.fillStyle = 'rgba(20,30,40,0.72)';
    g.fillRect(0, 640, 1280, 80);
    g.fillStyle = '#fff';
    g.font = '600 34px -apple-system, system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillText('Student camera: simulated in this automated demo', 640, 692);
  };
  setInterval(drawCam, 33);
  let camStream = null;
  navigator.mediaDevices.getUserMedia = async (c = {}) => {
    await ctx.resume();
    if (c.video) {
      camStream ??= cam.captureStream(30);
      return new MediaStream(camStream.getVideoTracks().map((t) => t.clone()));
    }
    return new MediaStream(mic.stream.getAudioTracks().map((t) => t.clone()));
  };

  // ---- captions and title cards --------------------------------------------------------------------------
  const style = document.createElement('style');
  style.textContent = `
    #demoCaption { position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%); z-index: 99999; max-width: min(1100px, 92vw);
      background: rgba(14, 22, 30, 0.88); color: #fff; border-radius: 14px; padding: 12px 20px; font: 500 19px/1.35 -apple-system, system-ui, sans-serif;
      box-shadow: 0 8px 30px rgba(0,0,0,.35); transition: opacity .4s; text-align: center; }
    #demoCaption small { display: block; font-size: 13px; letter-spacing: .08em; text-transform: uppercase; color: #8fd0ef; margin-bottom: 3px; font-weight: 700; }
    #demoCaption[hidden] { display: block; opacity: 0; }
    #demoCard { position: fixed; inset: 0; z-index: 100000; display: grid; place-items: center; background: linear-gradient(135deg, #0f2a3a, #246b8f);
      color: #fff; font-family: -apple-system, system-ui, sans-serif; transition: opacity .6s; text-align: center; }
    #demoCard h1 { font-size: 46px; margin: 0 0 14px; font-weight: 750; }
    #demoCard p { font-size: 22px; margin: 6px 0; opacity: .92; }
    #demoCard .fine { font-size: 16px; opacity: .75; margin-top: 22px; }
  `;
  document.addEventListener('DOMContentLoaded', () => document.head.append(style));
  window.__caption = (step, text) => {
    let el = document.getElementById('demoCaption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'demoCaption';
      document.body.append(el);
    }
    if (!text) return void (el.hidden = true);
    el.innerHTML = `${step ? `<small>${step}</small>` : ''}${text}`;
    el.hidden = false;
  };
  window.__card = (html) => {
    let el = document.getElementById('demoCard');
    if (!html) {
      if (el) {
        el.style.opacity = 0;
        setTimeout(() => el.remove(), 700);
      }
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.id = 'demoCard';
      document.body.append(el);
    }
    el.innerHTML = `<div>${html}</div>`;
    el.style.opacity = 1;
  };

  // ---- the tab recording: headless Chrome cannot capture its own tab, so the recorder script streams the
  // rendered page (DevTools screencast frames) back in, they are painted on a canvas, and the canvas is
  // recorded with the soundtrack. The soundtrack is delayed by the frames' measured travel time, so lips match.
  const delay = new DelayNode(ctx, { maxDelayTime: 1, delayTime: 0 });
  comp.disconnect();
  const limiter = new DynamicsCompressorNode(ctx, { threshold: -4, ratio: 20, attack: 0.001, release: 0.1, knee: 0 });
  comp.connect(new GainNode(ctx, { gain: 0.75 })).connect(limiter).connect(delay).connect(mix);
  window.__startCapture = async ({ receiver, types, width, height, audioDelay = 0.1 }) => {
    await ctx.resume();
    delay.delayTime.value = audioDelay;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const g2 = canvas.getContext('2d');
    g2.fillStyle = '#000';
    g2.fillRect(0, 0, width, height);
    const video = canvas.captureStream(30).getVideoTracks()[0];
    const lat = [];
    let drawing = Promise.resolve();
    window.__frame = (b64, ts) => {
      drawing = drawing.then(async () => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
        g2.drawImage(bmp, 0, 0, width, height);
        bmp.close();
        if (ts) lat.push(Date.now() / 1000 - ts);
      });
    };
    window.__frameLatency = () => {
      const a = lat.slice(-300).sort((x, y) => x - y);
      return a.length ? { median: a[a.length >> 1], n: lat.length } : null;
    };
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
    const rec = new MediaRecorder(new MediaStream([video, mix.stream.getAudioTracks()[0]]), { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 6_000_000, audioBitsPerSecond: 160_000 });
    let seq = 0;
    let failed = 0;
    let chain = Promise.resolve();
    rec.ondataavailable = (e) => {
      if (!e.data.size) return;
      const n = seq++;
      const blob = e.data;
      chain = chain.then(() =>
        fetch(`${receiver}/chunk?seq=${n}`, { method: 'POST', body: blob })
          .then((r) => void (r.ok || failed++))
          .catch(() => void failed++),
      );
    };
    rec.start(1000);
    window.__stopCapture = async () => {
      await drawing;
      await new Promise((r) => {
        rec.onstop = r;
        rec.stop();
      });
      await chain;
      video.stop();
      return { chunks: seq, failed, frames: lat.length, latency: window.__frameLatency() };
    };
    return { width, height, mimeType: rec.mimeType };
  };
})();
