import { analyze } from './gait.js';
import { AGES, SOURCES, NOT_ASSESSED, gaitReport, speedReport } from './refs.js';

const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const RECORD_SECONDS = 12;
const MAX_FILE_SECONDS = 30;
// Meta documents no way to detect the glasses, so the install address ends in ?glasses.
const GLASSES = new URLSearchParams(location.search).has('glasses');

const app = document.getElementById('app');
const video = document.getElementById('cam');
const file = document.getElementById('file');

const patient = { sex: 'F', age: '70-74' };
let speed = null; // latest timed walk, m/s
let distance = 4;
let screen = 'home';
let stream = null;
let job = 0; // bumps whenever the current capture or analysis is abandoned
let model = null;
let modelStatus = 'Body tracking downloads when you first film.';
let clock = 0; // the landmarker needs ever-increasing timestamps

// ---------- model ----------

async function fetchModel() {
  const cache = 'caches' in window ? await caches.open('gait-model-v1').catch(() => null) : null;
  const hit = await cache?.match(MODEL);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(MODEL);
  if (!res.ok) throw new Error(`model download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 5777746;
  const reader = res.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    setStatus(`Downloading pose model ${Math.min(99, Math.round((100 * got) / total))}%`);
  }
  const blob = new Blob(parts);
  await cache?.put(MODEL, new Response(blob)).catch(() => {});
  return new Uint8Array(await blob.arrayBuffer());
}

function loadModel() {
  model ??= (async () => {
    setStatus('Downloading body tracking…');
    const bytes = await fetchModel();
    setStatus('Starting pose engine…');
    const { FilesetResolver, PoseLandmarker } = await import(`${CDN}/vision_bundle.mjs`);
    const fileset = await FilesetResolver.forVisionTasks(`${CDN}/wasm`);
    const options = (delegate) => ({
      baseOptions: { modelAssetBuffer: bytes.slice(), delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
    const landmarker = await PoseLandmarker.createFromOptions(fileset, options('GPU'))
      .catch(() => PoseLandmarker.createFromOptions(fileset, options('CPU')));
    setStatus('Pose model ready');
    return landmarker;
  })().catch((e) => {
    model = null;
    setStatus(`Pose model failed: ${e.message}. Timed walk still works.`);
    throw e;
  });
  return model;
}

function setStatus(text) {
  modelStatus = text;
  const el = document.getElementById('status');
  if (el) el.textContent = text;
}

// ---------- rendering ----------

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  n.append(...kids.filter(Boolean));
  return n;
}
const button = (text, onclick, cls) => el('button', { onclick, class: cls }, text);
const card = (c, flag) => el('div', { class: flag ? 'card flag' : 'card', tabindex: 0 },
  el('b', {}, c.title), el('span', {}, c.text), c.next && el('span', {}, `Check next: ${c.next}`));

const focusables = () => [...app.querySelectorAll('button:not(:disabled), label.file, .card')];

function render(...nodes) {
  app.replaceChildren(...nodes.filter(Boolean));
  focusables()[0]?.focus();
  window.scrollTo(0, 0);
}

function go(name, ...args) {
  stopCamera();
  job++;
  if (screen === 'home' && name !== 'home') history.pushState({}, '');
  screen = name;
  SCREENS[name](...args);
}
const home = () => (screen === 'home' ? go('home') : history.back());
window.addEventListener('popstate', () => { screen = 'home'; go('home'); });

document.addEventListener('keydown', (e) => {
  const items = focusables();
  const i = items.indexOf(document.activeElement);
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  if (step) {
    e.preventDefault();
    const next = items[(i + step + items.length) % items.length];
    next?.focus();
    next?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && document.activeElement?.matches('label.file')) {
    file.click();
  }
});

// ---------- screens ----------

const who = () => `${patient.sex === 'M' ? 'Male' : 'Female'}, ${patient.age}`;

const SCREENS = {
  home() {
    render(
      el('h1', {}, 'Gait Check'),
      button(`Patient: ${who()}`, () => go('patient')),
      button('1. Timed walk (speed)', () => go('timed')),
      button('2. Film walking (glasses camera)', () => go('consent')),
      !GLASSES && el('label', { class: 'file', tabindex: 0, for: 'file' }, 'Analyze a video file'),
      button('Sources and limits', () => go('sources')),
      el('p', { class: 'dim', id: 'status' }, modelStatus),
      el('p', { class: 'dim' }, 'Screening aid for clinicians. Not a diagnosis.'),
    );
  },

  patient() {
    const sexButton = (s, name) => button(name, () => { patient.sex = s; go('patient'); }, patient.sex === s && 'on');
    const shift = (d) => () => {
      const i = Math.max(0, Math.min(AGES.length - 1, AGES.indexOf(patient.age) + d));
      patient.age = AGES[i];
      speed = null;
      go('patient');
    };
    render(
      el('h1', {}, `Patient: ${who()}`),
      el('p', { class: 'dim' }, 'Used only to pick reference values. No names are stored.'),
      el('div', { class: 'row' }, sexButton('F', 'Female'), sexButton('M', 'Male')),
      el('div', { class: 'row' }, button('Younger', shift(-1)), button('Older', shift(1))),
      button('Done', home),
    );
  },

  timed() {
    let started = null;
    const out = el('p', {}, 'Mark the distance, with 2 m extra at each end to speed up and slow down.');
    const distances = el('div', { class: 'row' }, ...[4, 6, 10].map((d) =>
      button(`${d} m`, () => { distance = d; go('timed'); }, distance === d && 'on')));
    const go_ = button('Start: first foot crosses line', () => {
      if (started == null) {
        started = performance.now();
        go_.textContent = 'Stop: crosses far line';
        out.textContent = 'Timing…';
        return;
      }
      const secs = (performance.now() - started) / 1000;
      started = null;
      go_.textContent = 'Start again';
      const v = distance / secs;
      if (v < 0.05 || v > 3) {
        out.textContent = `${secs.toFixed(1)} s is not a plausible walk. Try again.`;
        return;
      }
      speed = v;
      out.textContent = `${distance} m in ${secs.toFixed(1)} s = ${v.toFixed(2)} m/s`;
      if (!document.getElementById('see')) {
        const see = button('See interpretation', () => go('results', null));
        see.id = 'see';
        go_.after(see);
      }
    });
    render(el('h1', {}, 'Timed walk'), distances, go_, out, button('Home', home));
    go_.focus();
  },

  consent() {
    render(
      el('h1', {}, 'Before filming'),
      el('p', {}, 'Ask the patient. Say: "I will film you walking for 12 seconds. The video is analyzed on this device and is not saved."'),
      el('p', { class: 'dim' }, 'Stand still 4–5 m away, side-on to the walking path. Keep the whole body and feet in view; turn your head to follow. Keep your head level.'),
      button('Patient agreed: start camera', () => go('camera')),
      button('Cancel', home),
    );
  },

  async camera() {
    const mine = job;
    const msg = el('p', {}, 'Waiting for camera…');
    render(el('h1', {}, 'Camera'), msg, button('Cancel', home));
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 480 }, height: { ideal: 640 }, frameRate: { ideal: 30 } },
      });
      if (mine !== job) return s.getTracks().forEach((t) => t.stop());
      stream = s;
      video.srcObject = s;
      video.hidden = false;
      await video.play();
    } catch (e) {
      if (mine !== job) return;
      msg.textContent = {
        NotFoundError: 'No camera for this page. On glasses: check software v131+, verified Developer Mode, and add the app by URL.',
        NotAllowedError: 'Camera permission was not granted.',
        NotReadableError: 'Camera is busy. End other recording or calls, then retry.',
      }[e.name] ?? `Camera failed: ${e.message}`;
      return;
    }
    const rec = button('Record 12 seconds', async () => {
      rec.disabled = true;
      const frames = await record(mine, (left) => { msg.textContent = `● Recording, ${left} s left. Patient walks now.`; });
      if (mine !== job) return;
      stopCamera();
      await run(mine, frames.length, async (i) => {
        const bmp = await createImageBitmap(frames[i].blob);
        return { source: bmp, t: frames[i].t, w: bmp.width, h: bmp.height };
      });
    });
    rec.disabled = true;
    msg.textContent = 'Frame the patient. Preparing body tracking…';
    const status = el('p', { class: 'dim', id: 'status' }, modelStatus);
    msg.after(video, rec, status);
    try {
      await loadModel();
    } catch {
      if (mine === job) {
        msg.textContent = 'Body tracking could not load. Check the connection, then try again.';
      }
      return;
    }
    if (mine !== job) return;
    status.remove();
    msg.textContent = 'Frame the patient, then record.';
    rec.disabled = false;
    rec.focus();
  },

  results(result) {
    const gait = result && gaitReport(result, patient);
    const timed = speed != null ? speedReport(speed, patient) : null;
    const flags = [...(timed?.flags ?? []), ...(gait?.flags ?? [])];
    const lines = [...(timed?.lines ?? []), ...(gait?.lines ?? [])];
    const usable = result && result.steps >= 4;
    const summary = flags.length
      ? `${flags.length} item${flags.length > 1 ? 's' : ''} to review`
      : usable || timed ? 'No flags in what was measured' : 'Not enough to evaluate';
    const missing = [!timed && 'speed (do a timed walk)', !usable && 'walking pattern (film a walk)'].filter(Boolean);
    render(
      el('h1', {}, summary),
      el('p', { class: 'dim' }, `${who()}. ${missing.length ? `Still missing: ${missing.join(', ')}.` : ''}`),
      ...(gait?.notes ?? []).map((n) => card({ title: 'Recording problem', text: n }, true)),
      ...flags.map((f) => card(f, true)),
      ...lines.map((l) => card(l, false)),
      card({ title: 'Limits', text: NOT_ASSESSED }),
      result && el('p', { class: 'dim' }, `${result.steps} steps, ${result.passes} pass(es), ${result.fps.toFixed(0)} frames/s, body found in ${Math.round(100 * result.detected)}% of frames.`),
      !GLASSES && navigator.clipboard && button('Copy report', (e) => {
        const text = [`Gait Check: ${who()}`, summary, ...[...flags, ...lines].map((c) => `- ${c.title}: ${c.text}`), NOT_ASSESSED].join('\n');
        navigator.clipboard.writeText(text).then(() => { e.target.textContent = 'Copied'; }, () => { e.target.textContent = 'Copy failed'; });
      }),
      button('Home', home),
      button('New patient', () => { speed = null; home(); }),
    );
  },

  sources() {
    render(
      el('h1', {}, 'Sources and limits'),
      card({ title: 'Not a medical device', text: 'Not clinically validated or cleared. Use it to prompt your own assessment. Healthy-population references may not fit your patient.' }, true),
      ...SOURCES.map(([title, text, pmid]) => card({ title, text: `${text} PMID ${pmid}.` })),
      button('Home', home),
    );
  },
};

// ---------- capture and analysis ----------

function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  video.hidden = true;
}

// Keep frames as small JPEGs and analyze afterwards, so a slow processor
// does not lower the frame rate of the measurement.
async function record(mine, onTick) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext('2d');
  const frames = [];
  const start = performance.now();
  let last = -1;
  while (mine === job) {
    await new Promise(requestAnimationFrame);
    const now = (performance.now() - start) / 1000;
    if (now >= RECORD_SECONDS) break;
    if (video.currentTime === last) continue;
    last = video.currentTime;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.8));
    frames.push({ blob, t: now });
    onTick(Math.ceil(RECORD_SECONDS - now));
  }
  return frames;
}

async function run(mine, count, getFrame) {
  const msg = el('p', {}, 'Preparing…');
  render(el('h1', {}, 'Analyzing'), msg, el('p', { class: 'dim', id: 'status' }, modelStatus), button('Cancel', home));
  try {
    const landmarker = await loadModel();
    const frames = [];
    const began = performance.now();
    const base = clock + 1000;
    for (let i = 0; i < count && mine === job; i++) {
      const f = await getFrame(i);
      clock = Math.max(clock + 1, base + Math.round(f.t * 1000));
      const res = landmarker.detectForVideo(f.source, clock);
      frames.push({ t: f.t, w: f.w, h: f.h, lm: res.landmarks[0] ?? null });
      f.source.close?.();
      const left = (((performance.now() - began) / (i + 1)) * (count - i - 1)) / 1000;
      msg.textContent = `Frame ${i + 1} of ${count}. About ${Math.ceil(left)} s left.`;
      await new Promise((r) => setTimeout(r));
    }
    if (mine !== job) return;
    screen = 'results';
    SCREENS.results(analyze(frames));
  } catch (e) {
    if (mine === job) msg.textContent = `Analysis failed: ${e.message}`;
  }
}

async function analyzeFile(blob) {
  go('busy');
  const mine = job;
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = URL.createObjectURL(blob);
  try {
    await new Promise((ok, fail) => { v.onloadeddata = ok; v.onerror = () => fail(new Error('This video format cannot be read here.')); });
    const fps = 30;
    const secs = Math.min(v.duration, MAX_FILE_SECONDS);
    if (!Number.isFinite(secs)) throw new Error('This video has no readable length.');
    await run(mine, Math.floor(secs * fps), async (i) => {
      const t = i / fps;
      await new Promise((ok) => { v.onseeked = ok; v.currentTime = t + 0.001; });
      return { source: await createImageBitmap(v), t, w: v.videoWidth, h: v.videoHeight };
    });
  } catch (e) {
    if (mine === job) render(el('h1', {}, 'Could not analyze'), el('p', {}, e.message), button('Home', home));
  } finally {
    URL.revokeObjectURL(v.src);
  }
}
SCREENS.busy = () => render(el('h1', {}, 'Opening video…'), button('Cancel', home));

file.addEventListener('change', () => {
  const picked = file.files[0];
  file.value = '';
  if (picked) analyzeFile(picked);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && stream) home();
});

SCREENS.home();
