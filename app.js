import { analyze, framing, MIN_STEPS } from './gait.js?v=2';
import { createTracking } from './loader.js?v=2';
import { AGES, EXPERIMENTAL, SOURCES, NOT_ASSESSED, describePerson, gaitReport, headline, newPerson, skippedComparisons, speedReport } from './refs.js?v=2';

const RECORD_SECONDS = 15;
const MAX_FILE_SECONDS = 30;
// Meta documents no way to detect the glasses, so the install address ends in ?glasses.
const GLASSES = new URLSearchParams(location.search).has('glasses');

const app = document.getElementById('app');
const video = document.getElementById('cam');
const file = document.getElementById('file');

// Everything about the current person. Replaced, never reused, for the next one.
const newCheck = () => ({ person: newPerson(), distance: null, speed: null, result: null, filming: false, editing: false });
let check = newCheck();
let screen = 'home';
let stream = null;
let job = 0; // bumps whenever the current capture or analysis is abandoned
let clock = 0; // the landmarker needs ever-increasing timestamps

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- body tracking ----------

async function startEngine(files) {
  const url = (name, type) => URL.createObjectURL(new Blob([files[name]], { type }));
  const { PoseLandmarker } = await import(url('bundle', 'text/javascript'));
  const fileset = { wasmLoaderPath: url('glue', 'text/javascript'), wasmBinaryPath: url('wasm', 'application/wasm') };
  const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: files.model.slice(), delegate },
    runningMode: 'VIDEO',
    numPoses: 1,
  });
  try {
    return { engine: await make('GPU'), delegate: 'GPU' };
  } catch {
    return { engine: await make('CPU'), delegate: 'CPU' };
  }
}

const tracking = createTracking({
  start: startEngine,
  openCache: async () => ('caches' in window ? caches.open('gait-model-v1') : null),
  onState: showTracking,
});
const prepare = () => tracking.load().catch(() => {}); // failures are shown by showTracking

function trackingText({ phase, percent, error }) {
  return {
    idle: 'Getting body tracking ready…',
    downloading: `Getting body tracking ready: ${percent}%. The first time can take a few minutes.`,
    starting: 'Starting body tracking…',
    ready: 'Body tracking is ready.',
    failed: `Body tracking isn't ready. ${error} You can still time a walk.`,
  }[phase];
}

function showTracking(s) {
  const strip = document.getElementById('tracking');
  if (strip) {
    strip.querySelector('p').textContent = trackingText(s);
    strip.querySelector('.bar').hidden = s.phase === 'ready' || s.phase === 'failed';
    strip.querySelector('.bar i').style.width = `${s.percent}%`;
    strip.querySelector('button').hidden = s.phase !== 'failed';
  }
  for (const b of app.querySelectorAll('[data-needs-tracking]')) b.disabled = s.phase !== 'ready';
}

// ---------- building blocks ----------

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
  el('b', {}, c.title), c.text && el('span', {}, c.text), c.next && el('span', {}, `Check next: ${c.next}`));
// Plain instructions take the first focus, so a stray select never picks an answer.
const say = (...lines) => el('div', { class: 'say', tabindex: 0 }, ...lines.map((t) => el('p', {}, t)));
const heading = (text, step) => el('header', {}, step && el('small', {}, `Step ${step} of 5`), el('h1', {}, text));
const row = (...kids) => el('div', { class: 'row' }, ...kids);
const trackingStrip = () => el('div', { id: 'tracking' }, el('p', { class: 'dim' }), el('div', { class: 'bar' }, el('i')),
  button('Try again', prepare));

const focusables = () => [...app.querySelectorAll('button:not(:disabled):not([hidden]), label.file, .card, .say')];

function render(...nodes) {
  app.replaceChildren(...nodes.filter(Boolean));
  showTracking(tracking.state);
  focusables()[0]?.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

// ---------- moving between screens ----------

const previous = () => ({
  consent: 'home',
  sex: check.editing ? 'results' : 'consent',
  age: 'sex',
  timed: 'age',
  setup: 'timed',
  camera: 'setup',
  analyzing: 'setup',
  results: check.filming ? 'setup' : 'timed',
}[screen] ?? 'home');

let inHistory = false; // one browser-history entry stands for "not on the home screen"
let ignorePop = false;
function go(name) {
  stopCamera();
  job++;
  screen = name;
  if (name !== 'home' && !inHistory) {
    history.pushState({}, '');
    inHistory = true;
  } else if (name === 'home' && inHistory) {
    inHistory = false;
    ignorePop = true;
    history.back();
  }
  SCREENS[name]();
}
window.addEventListener('popstate', () => {
  if (ignorePop) {
    ignorePop = false;
    return;
  }
  const back = previous();
  inHistory = false;
  go(back);
});
const backButton = () => button('Back', () => go(previous()), 'quiet');

document.addEventListener('keydown', (e) => {
  const active = document.activeElement;
  const cols = active?.closest('.grid') && /^Arrow(Up|Down)$/.test(e.key) ? 3 : 1;
  const step = { ArrowDown: cols, ArrowRight: 1, ArrowUp: -cols, ArrowLeft: -1 }[e.key];
  if (step) {
    e.preventDefault();
    const items = focusables();
    const i = items.indexOf(active);
    let next = items[(i + step + items.length) % items.length];
    // Moving up or down out of the grid goes to its nearest neighbor.
    if (cols > 1 && !next?.closest('.grid')) {
      const cells = items.filter((n) => n.closest('.grid'));
      next = items[items.indexOf(step > 0 ? cells.at(-1) : cells[0]) + Math.sign(step)] ?? items[0];
    }
    next?.focus();
    next?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && active?.matches('label.file')) {
    file.click();
  }
});

// ---------- screens ----------

const afterTiming = () => go(check.filming && !check.result ? 'setup' : 'results');
const HOW = [
  ['1. Ask', 'Get the person\'s agreement before you time or film them.'],
  ['2. About them', 'Choose sex and age range to compare with published averages, or skip.'],
  ['3. Time a walk', 'Mark 4, 6 or 10 m. Select start and stop as they cross the lines.'],
  ['4. Film from the side', `Stand still, 4–5 m from their path. They walk back and forth for ${RECORD_SECONDS} seconds.`],
  ['5. Results', 'See what was measured, what to review and what to check next.'],
];

const SCREENS = {
  home() {
    render(
      heading('Gait Check'),
      el('p', {}, 'Time and film a short walk to look at speed, rhythm and how even the steps are.'),
      button('Start a walk check', () => { check = newCheck(); go('consent'); }, 'main'),
      button('How it works', () => go('help')),
      button('Sources and limits', () => go('sources')),
      trackingStrip(),
      el('p', { class: 'dim' }, 'Experimental. Not clinically validated, not for assessment. Needs internet.'),
    );
  },

  help() {
    const t = tracking.state;
    render(
      heading('How it works'),
      ...HOW.map(([title, text]) => card({ title, text })),
      card({ title: 'This device', text: t.phase === 'ready' ? `Body tracking was ready in ${t.seconds.toFixed(0)} s (${t.delegate}).` : trackingText(t) }),
      backButton(),
    );
  },

  consent() {
    const agree = (filming) => () => { check.filming = filming; go('sex'); };
    render(
      heading('Ask first', 1),
      say('Say: "May I time and film you walking? The video is analyzed on this device and is not saved."'),
      button('Yes to timing and filming', agree(true)),
      button('Timing only, no camera', agree(false)),
      button('They said no: stop', () => go('home'), 'quiet'),
    );
  },

  sex() {
    const pick = (sex) => () => { check.person.sex = sex; go('age'); };
    render(
      heading('Their sex', 2),
      say('Average walking speed and rhythm differ by sex and age. Your answer only picks which published average to compare with.'),
      row(button('Female', pick('F')), button('Male', pick('M'))),
      button('Skip: don\'t compare', pick(null)),
      backButton(),
    );
  },

  age() {
    const pick = (age) => () => {
      check.person.age = age;
      const { editing } = check;
      check.editing = false;
      go(editing ? 'results' : 'timed');
    };
    render(
      heading('Their age range', 2),
      say('Choose one, or skip. Without it, averages and older-adult cutoffs are left out.'),
      el('div', { class: 'grid' }, ...AGES.map((a) => button(a, pick(a)))),
      button('Skip: don\'t compare', pick(null)),
      backButton(),
    );
  },

  timed() {
    let started = null;
    const info = say('Mark a straight line, with 2 m spare at each end. They walk at their normal pace.');
    const line = info.querySelector('p');
    const start = button('Start timer', () => {
      if (started == null) {
        started = performance.now();
        start.textContent = 'Stop: they cross the far line';
        line.textContent = 'Timing… select stop when their first foot crosses the far line.';
        picks.hidden = true;
        start.focus();
        return;
      }
      const secs = (performance.now() - started) / 1000;
      const v = check.distance / secs;
      started = null;
      start.textContent = 'Time it again';
      picks.hidden = false;
      if (v < 0.05 || v > 3) {
        line.textContent = `${secs.toFixed(1)} s is not a plausible walk. Try again.`;
        return;
      }
      check.speed = v;
      line.textContent = `${check.distance} m in ${secs.toFixed(1)} s = ${v.toFixed(2)} m/s`;
      next.textContent = 'Next';
      next.focus();
    }, 'main');
    const choose = (d) => (e) => {
      check.distance = d;
      for (const b of picks.children) b.className = b === e.currentTarget ? 'on' : '';
      line.textContent = `${d} m chosen. Select start when their first foot crosses the first line.`;
      start.disabled = false;
      start.focus();
    };
    const picks = row(...[4, 6, 10].map((d) => button(`${d} m`, choose(d), check.distance === d && 'on')));
    start.disabled = !check.distance;
    const next = button(check.speed == null ? 'Skip timing' : 'Keep last time', afterTiming);
    render(heading('Time a walk', 3), info, picks, start, next, backButton());
  },

  setup() {
    const open = button('Open camera', () => go('camera'), 'main');
    open.dataset.needsTracking = '';
    render(
      heading('Get ready to film', 4),
      say('Stand still, 4–5 m to the side of their path. Lean on a wall if you can.',
        `Ask them to walk back and forth for ${RECORD_SECONDS} seconds. One pass is usually too few steps.`),
      open,
      !GLASSES && el('label', { class: 'file', tabindex: 0, for: 'file' }, 'Use a saved video'),
      button('Skip filming', () => go('results')),
      backButton(),
      trackingStrip(),
    );
  },

  async camera() {
    const mine = job;
    const info = say('Waiting for the camera…');
    const line = info.querySelector('p');
    render(heading('Line up the shot', 4), info, backButton());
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
      line.textContent = {
        NotFoundError: 'No camera for this page. On glasses: check software v131 or later and verified Developer Mode.',
        NotAllowedError: 'Camera permission was not given.',
        NotReadableError: 'The camera is busy. End other recordings or calls.',
      }[e.name] ?? `The camera failed: ${e.message}`;
      info.after(button('Try again', () => go('camera')), button('Skip filming', () => go('results')));
      return;
    }

    let recording = false;
    const rec = button(`Record ${RECORD_SECONDS} seconds`, async () => {
      recording = true;
      rec.remove();
      for (let n = 3; n > 0; n--) {
        line.textContent = `Ask them to start walking… ${n}`;
        await sleep(1000);
        if (mine !== job) return;
      }
      const frames = await record(mine, (left) => { line.textContent = `● Recording, ${left} s left. Keep your head still and both feet in view.`; });
      if (mine !== job) return;
      go('analyzing');
      run(job, frames.length, async (i) => {
        const bmp = await createImageBitmap(await (await fetch(frames[i].url)).blob());
        frames[i].url = null; // analyzed, so let it go
        return { source: bmp, t: frames[i].t, w: bmp.width, h: bmp.height };
      });
    }, 'main');
    line.textContent = 'Checking the view…';
    info.after(video, rec);

    // Advice while lining up. Stops before recording, so it cannot slow the recording down.
    const engine = await tracking.load().catch(() => null);
    while (engine && mine === job && !recording) {
      clock += 1000;
      const lm = engine.detectForVideo(video, clock).landmarks[0] ?? null;
      const now = framing(lm, video.videoWidth, video.videoHeight);
      line.textContent = {
        ok: '✓ Whole body in view. Select Record when they are ready.',
        nobody: 'Nobody found yet. Look at them so their whole body is in view.',
        head: 'Their head is cut off. Step back or look a little higher.',
        feet: 'Their feet are cut off. Step back or look a little lower.',
        side: 'They are at the edge. Turn your head toward them.',
        far: 'They look small. Move a little closer.',
        posture: 'Can\'t see them clearly. Clear the view of their legs and check the light.',
      }[now];
      await sleep(700);
    }
  },

  analyzing() {
    render(heading('Counting steps', 4), el('div', { class: 'say' }, el('p', { id: 'progress' }, 'Preparing…'), el('p', { id: 'count' })),
      el('div', { class: 'bar' }, el('i', { id: 'done' })), button('Cancel', () => go('setup')));
  },

  results() {
    check.editing = false;
    const { person, speed, result } = check;
    const gait = result && gaitReport(result, person);
    const timed = speed != null ? speedReport(speed, person) : null;
    const flags = [...(timed?.flags ?? []), ...(gait?.flags ?? [])];
    const lines = [...(timed?.lines ?? []), ...(gait?.lines ?? [])];
    const usable = result?.steps >= MIN_STEPS;
    const summary = headline({ flags: flags.length, measured: usable || timed });
    const skipped = skippedComparisons({ person, speed, r: result });
    const redo = check.filming && button(result ? 'Film again' : 'Film a walk', () => go('setup'), result && !usable ? 'main' : null);
    render(
      heading(summary, 5),
      card(EXPERIMENTAL, true),
      el('p', { class: 'dim' }, `${describePerson(person)}.`),
      ...(gait?.notes ?? []).map((n) => card({ title: usable ? 'About this recording' : 'Recording not usable', text: n }, true)),
      result?.tips.length && card({ title: 'Next time', text: result.tips.slice(0, 3).join(' ') }),
      result && !usable && redo,
      skipped.length && card({ title: 'Not compared', text: skipped.join(' ') }),
      ...flags.map((f) => card(f, true)),
      ...lines.map((l) => card(l, false)),
      result && card({ title: `Usable steps: ${result.found} (at least ${MIN_STEPS} needed)`, text: `${result.passes ? `In ${result.passes} stretch${result.passes === 1 ? '' : 'es'} of walking.` : 'No walking found.'} Whole body in view for ${Math.round(100 * result.wholeBody)}% of the recording, ${result.fps.toFixed(0)} pictures per second.` }),
      card({ title: 'Limits', text: NOT_ASSESSED }),
      (usable || !result) && redo,
      button(timed ? 'Time again' : 'Time a walk', () => go('timed')),
      button('Change sex or age', () => { check.editing = true; go('sex'); }),
      !GLASSES && navigator.clipboard && button('Copy report', (e) => {
        const text = [`Gait Check: ${describePerson(person)}`, `${EXPERIMENTAL.title}. ${EXPERIMENTAL.text}`, summary, skipped.length && `Not compared: ${skipped.join(' ')}`, ...(gait?.notes ?? []), ...[...flags, ...lines].map((c) => `- ${c.title}: ${c.text}`), NOT_ASSESSED].filter(Boolean).join('\n');
        navigator.clipboard.writeText(text).then(() => { e.target.textContent = 'Copied'; }, () => { e.target.textContent = 'Copy failed'; });
      }),
      button('Finish and clear', () => { check = newCheck(); go('home'); }),
    );
  },

  sources() {
    render(
      heading('Sources and limits'),
      card({ title: 'Not a medical device', text: 'Experimental. Not clinically validated or cleared, and not for assessing anyone. Healthy-population references may not fit your patient.' }, true),
      card({ title: 'How steps are counted', text: 'Each time the heels are furthest apart. This is the app\'s own method, tested only on simulated walking. Very short, shuffling steps can be missed.' }),
      ...SOURCES.map(([title, text, pmid]) => card({ title, text: `${text} PMID ${pmid}.` })),
      backButton(),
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

// Resolves at the next new camera picture, or after a pause if the camera stalls.
const nextPicture = () => Promise.race([
  new Promise((r) => (video.requestVideoFrameCallback ? video.requestVideoFrameCallback(() => r(true)) : requestAnimationFrame(() => r(true)))),
  sleep(250).then(() => false),
]);

// Keep pictures as small JPEGs and analyze afterwards, so slow analysis does not lower
// the frame rate. toDataURL compresses at once; toBlob can wait about a second per
// picture before it starts, which left too few pictures to see steps.
async function record(mine, onTick) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext('2d');
  const frames = [];
  const start = performance.now();
  let shown = 0;
  let last = -1;
  while (mine === job) {
    const fresh = await nextPicture();
    const t = (performance.now() - start) / 1000;
    if (t >= RECORD_SECONDS) break;
    const left = Math.ceil(RECORD_SECONDS - t);
    if (left !== shown) onTick(shown = left);
    if (!fresh || video.currentTime === last) continue;
    last = video.currentTime;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    frames.push({ url: canvas.toDataURL('image/jpeg', 0.8), t });
  }
  return frames;
}

async function run(mine, count, getFrame) {
  const put = (id, text) => { const n = document.getElementById(id); if (n) n.textContent = text; };
  try {
    const engine = await tracking.load();
    const frames = [];
    const began = performance.now();
    const base = clock + 1000;
    for (let i = 0; i < count && mine === job; i++) {
      const f = await getFrame(i);
      clock = Math.max(clock + 1, base + Math.round(f.t * 1000));
      const res = engine.detectForVideo(f.source, clock);
      frames.push({ t: f.t, w: f.w, h: f.h, lm: res.landmarks[0] ?? null });
      f.source.close?.();
      const left = (((performance.now() - began) / (i + 1)) * (count - i - 1)) / 1000;
      put('progress', `About ${Math.ceil(left)} s left.`);
      if (i % 30 === 29) put('count', `Usable steps so far: ${analyze(frames).found} (need ${MIN_STEPS})`);
      const bar = document.getElementById('done');
      if (bar) bar.style.width = `${(100 * (i + 1)) / count}%`;
      await sleep(0);
    }
    if (mine !== job) return;
    check.result = analyze(frames);
    go('results');
  } catch (e) {
    if (mine === job) put('progress', `Analysis failed: ${e.message}`);
  }
}

async function analyzeFile(blob) {
  go('analyzing');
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
    if (mine === job) document.getElementById('progress').textContent = e.message;
  } finally {
    URL.revokeObjectURL(v.src);
  }
}

file.addEventListener('change', () => {
  const picked = file.files[0];
  file.value = '';
  if (picked) analyzeFile(picked);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && stream) go('setup');
});

SCREENS.home();
prepare(); // files only; the camera is opened by the "Open camera" button and nothing else
