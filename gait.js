// Side-view gait measurements from pose landmarks. Pure functions, no DOM.
// Steps (and so cadence) are counted each time the two heels are furthest apart,
// which needs no left/right identity and is unaffected by the whole picture moving.
// Left/right timing follows the coordinate method of Zeni et al. 2008: heel strike is
// the heel's furthest point ahead of the hips, toe-off the toe's furthest point behind.
// The step counter is an engineering choice and has not been validated on real walkers.

export const MIN_STEPS = 4;

export const LM = {
  L: { shoulder: 11, hip: 23, knee: 25, ankle: 27, heel: 29, toe: 31 },
  R: { shoulder: 12, hip: 24, knee: 26, ankle: 28, heel: 30, toe: 32 },
};

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
// Standard error of the mean: how far the average could be off, given the scatter.
const stdErr = (a) => {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1) / a.length);
};
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const percentile = (a, p) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const smooth = (v) => v.map((x, i) => (i && i < v.length - 1 ? (v[i - 1] + 2 * x + v[i + 1]) / 4 : x));

// Angle at b, in degrees, between b->a and b->c.
export function angle(a, b, c) {
  const u = [a.x - b.x, a.y - b.y];
  const v = [c.x - b.x, c.y - b.y];
  const cos = (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v));
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

const CORE = [23, 24, 25, 26, 27, 28, 29, 30, 31, 32];

// Which part of a whole person is outside the picture, if any.
function cutOff(lm) {
  if ([0, 11, 12].some((i) => lm[i].y <= 0)) return 'head';
  if (CORE.some((i) => lm[i].y >= 1)) return 'feet';
  if ([0, 11, 12, ...CORE].some((i) => lm[i].x <= -0.01 || lm[i].x >= 1.01)) return 'side';
  return null;
}

// frame: { t: seconds, lm: 33 landmarks in normalized image coords | null, w, h }
function toPixels(f) {
  if (!f.lm) return null;
  const p = f.lm.map((q) => ({ x: q.x * f.w, y: q.y * f.h, v: q.visibility ?? 1 }));
  if (mean(CORE.map((i) => p[i].v)) < 0.5) return null;
  const mid = (i, j) => ({ x: (p[i].x + p[j].x) / 2, y: (p[i].y + p[j].y) / 2 });
  const hip = mid(23, 24);
  const shoulder = mid(11, 12);
  const leg = mean(['L', 'R'].map((s) => {
    const k = LM[s];
    return Math.hypot(p[k.hip].x - p[k.knee].x, p[k.hip].y - p[k.knee].y) +
      Math.hypot(p[k.knee].x - p[k.ankle].x, p[k.knee].y - p[k.ankle].y);
  }));
  // Positive when the toes point to image right.
  const facing = (p[31].x - p[29].x + (p[32].x - p[30].x)) / (2 * leg);

  // The model guesses at body parts it cannot see, so reject frames that are not
  // a whole, plausibly proportioned, upright person.
  const cut = cutOff(f.lm);
  const torso = Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y) / leg;
  const upright = Math.max(p[27].y, p[28].y) - hip.y > 0.75 * leg && shoulder.y < hip.y;
  const knees = ['L', 'R'].every((s) => 180 - angle(p[LM[s].hip], p[LM[s].knee], p[LM[s].ankle]) < 100);
  const shaped = upright && knees && torso > 0.35 && torso < 0.95;
  const issue = cut ?? (shaped ? null : 'posture');
  return { t: f.t, h: f.h, p, hip, shoulder, leg, facing, issue, ok: !issue };
}

// Live advice while lining up the shot: 'ok', 'nobody', 'head', 'feet', 'side', 'far' or 'posture'.
export function framing(lm, w, h) {
  if (!lm) return 'nobody';
  const cut = cutOff(lm);
  if (cut) return cut;
  const f = toPixels({ t: 0, lm, w, h });
  if (!f) return 'nobody';
  if (f.leg < 0.11 * h) return 'far';
  return f.issue ?? 'ok';
}

// Frames that pass the checks above and whose leg length agrees with their neighbors.
function usableFrames(seen) {
  return seen.filter((f) => {
    if (!f.ok) return false;
    const local = median(seen.filter((g) => g.ok && Math.abs(g.t - f.t) < 1).map((g) => g.leg));
    return Math.abs(f.leg / local - 1) < 0.2;
  });
}

// Split into stretches of continuous walking in one direction.
function segments(seen) {
  const dirs = seen.map((_, i) => Math.sign(median(seen.slice(Math.max(0, i - 4), i + 5).map((f) => f.facing))));
  const out = [];
  let cur = null;
  seen.forEach((f, i) => {
    if (!dirs[i]) return;
    const prev = cur && cur.frames[cur.frames.length - 1];
    if (!cur || cur.dir !== dirs[i] || f.t - prev.t > 0.3) out.push((cur = { dir: dirs[i], frames: [] }));
    cur.frames.push(f);
  });
  return out.filter((s) => s.frames.length > 5 && s.frames[s.frames.length - 1].t - s.frames[0].t >= 1.2);
}

// Local maxima that rise at least `prom` above the signal on both sides,
// at least `gap` seconds apart. Times are refined with a parabola fit.
export function peaks(t, v, prom, gap) {
  const found = [];
  for (let i = 1; i < v.length - 1; i++) {
    if (!(v[i] >= v[i - 1] && v[i] > v[i + 1])) continue;
    let lo = v[i];
    let j = i - 1;
    for (; j >= 0 && v[j] <= v[i]; j--) lo = Math.min(lo, v[j]);
    let ro = v[i];
    let k = i + 1;
    for (; k < v.length && v[k] <= v[i]; k++) ro = Math.min(ro, v[k]);
    if (v[i] - Math.max(lo, ro) < prom) continue;
    const den = v[i - 1] - 2 * v[i] + v[i + 1];
    const d = den ? Math.max(-0.5, Math.min(0.5, (0.5 * (v[i - 1] - v[i + 1])) / den)) : 0;
    const step = d >= 0 ? t[i + 1] - t[i] : t[i] - t[i - 1];
    found.push({ i, t: t[i] + d * step, v: v[i] });
  }
  const kept = [];
  for (const pk of [...found].sort((a, b) => b.v - a.v)) {
    if (kept.every((q) => Math.abs(q.t - pk.t) >= gap)) kept.push(pk);
  }
  return kept.sort((a, b) => a.t - b.t);
}

// Times between moments when the heels are furthest apart, within one stretch.
function stepIntervals(fs) {
  const t = fs.map((f) => f.t);
  const apart = smooth(smooth(fs.map((f) => Math.abs(f.p[LM.L.heel].x - f.p[LM.R.heel].x) / f.leg)));
  // 0.2 leg lengths is the smallest rise that gave no false steps for a simulated person
  // standing still in a badly shaking picture. Steps under about 0.3 leg lengths can be missed.
  const tops = peaks(t, apart, 0.2, 0.3).filter((pk) => pk.v >= 0.25);
  const out = [];
  for (let i = 1; i < tops.length; i++) {
    const [a, b] = [tops[i - 1], tops[i]];
    const dt = b.t - a.t;
    // A lost stretch of video can hide a step, so do not time across one.
    const lost = t.slice(a.i, b.i + 1).some((x, j, all) => j && x - all[j - 1] > 0.2);
    if (!lost && dt > 0.25 && dt < 1.2) out.push(dt);
  }
  return out;
}

// Counts moments where the tracker appears to have traded the left and right legs:
// each heel jumps to where the other one was expected.
function legSwaps(fs) {
  const rel = fs.map((f) => ['L', 'R'].map((s) => (f.p[LM[s].heel].x - f.hip.x) / f.leg));
  let swaps = 0;
  for (let i = 2; i < fs.length; i++) {
    const dt = fs[i].t - fs[i - 1].t;
    const before = fs[i - 1].t - fs[i - 2].t;
    if (dt > 0.15 || before > 0.15) continue;
    const [pl, pr] = [0, 1].map((s) => rel[i - 1][s] + ((rel[i - 1][s] - rel[i - 2][s]) * dt) / before);
    const [l, r] = rel[i];
    const keep = Math.abs(l - pl) + Math.abs(r - pr);
    const trade = Math.abs(r - pl) + Math.abs(l - pr);
    if (keep > 0.35 && trade < 0.5 * keep) swaps++;
  }
  return swaps;
}

// How much the picture jumped about, from the hips' acceleration (leg lengths per s²).
function jumpiness(fs) {
  const out = [];
  let a = 0;
  for (let i = 1; i < fs.length - 1; i++) {
    while (fs[i].t - fs[a + 1]?.t >= 0.1) a++;
    let b = i + 1;
    while (b < fs.length - 1 && fs[b].t - fs[i].t < 0.1) b++;
    const h1 = fs[i].t - fs[a].t;
    const h2 = fs[b].t - fs[i].t;
    if (h1 > 0.2 || h2 > 0.2 || h1 <= 0) continue;
    const acc = (k) => (2 * ((fs[b].hip[k] - fs[i].hip[k]) / h2 - (fs[i].hip[k] - fs[a].hip[k]) / h1)) / (h1 + h2) / fs[i].leg;
    out.push(Math.hypot(acc('x'), acc('y')));
  }
  return median(out) ?? 0;
}

export function analyze(frames) {
  const seen = frames.map(toPixels).filter(Boolean);
  const good = usableFrames(seen);
  // Walking in and out of the side of the view is expected, so those frames are
  // neither measured nor counted as tracking failures.
  const atSide = seen.filter((f) => f.issue === 'side').length;
  const inView = seen.length - atSide;
  const quality = inView ? good.length / inView : 0;
  const segs = segments(good);
  const acc = { L: blank(), R: blank() };
  const stepTimes = [];
  const changes = []; // step-to-step change, comparing like with like so a limp is not noise
  let swaps = 0;
  const lean = [];
  let strikes = 0;
  let alternating = 0;
  let pairs = 0;

  for (const seg of segs) {
    const fs = seg.frames;
    const t = fs.map((f) => f.t);
    const steps = stepIntervals(fs);
    stepTimes.push(...steps);
    for (let i = 2; i < steps.length; i++) changes.push(Math.abs(steps[i] - steps[i - 2]));
    swaps += legSwaps(fs);
    const events = [];
    for (const side of ['L', 'R']) {
      const k = LM[side];
      const heel = smooth(fs.map((f) => (seg.dir * (f.p[k.heel].x - f.hip.x)) / f.leg));
      const toe = smooth(fs.map((f) => (seg.dir * (f.p[k.toe].x - f.hip.x)) / f.leg));
      const hs = peaks(t, heel, 0.2, 0.6);
      const to = peaks(t, toe.map((x) => -x), 0.2, 0.6);
      for (const h of hs) {
        events.push({ side, t: h.t });
        const off = to.find((o) => o.t > h.t);
        if (off && off.t - h.t > 0.3 && off.t - h.t < 1.5) acc[side].stance.push(off.t - h.t);
        const f = fs[h.i];
        acc[side].stepLen.push(Math.abs(f.p[LM.L.heel].x - f.p[LM.R.heel].x) / f.leg);
      }
      for (const o of to) {
        const next = hs.find((h) => h.t > o.t);
        if (next && next.t - o.t > 0.2 && next.t - o.t < 0.9) acc[side].swing.push(next.t - o.t);
      }
      for (const f of fs) {
        if (Math.min(f.p[k.hip].v, f.p[k.knee].v, f.p[k.ankle].v) >= 0.5) {
          acc[side].knee.push(180 - angle(f.p[k.hip], f.p[k.knee], f.p[k.ankle]));
        }
      }
    }
    events.sort((a, b) => a.t - b.t);
    strikes += events.length;
    for (let i = 1; i < events.length; i++) {
      pairs++;
      const dt = events[i].t - events[i - 1].t;
      if (events[i].side === events[i - 1].side) continue;
      alternating++;
      if (dt > 0.25 && dt < 1.2) acc[events[i].side].step.push(dt);
    }
    for (const f of fs) {
      lean.push((Math.atan2(seg.dir * (f.shoulder.x - f.hip.x), f.hip.y - f.shoulder.y) * 180) / Math.PI);
    }
  }

  const duration = frames.length > 1 ? frames[frames.length - 1].t - frames[0].t : 0;
  const fps = duration ? (frames.length - 1) / duration : 0;
  const walkFrames = segs.reduce((n, s) => n + s.frames.length, 0);
  const alternation = pairs ? alternating / pairs : 0;
  const stepTime = median(stepTimes);

  const side = (a) => ({
    stance: mean(a.stance),
    swing: mean(a.swing),
    stepTime: mean(a.step),
    stepLen: mean(a.stepLen),
    err: { stance: stdErr(a.stance), swing: stdErr(a.swing), stepLen: stdErr(a.stepLen) },
    kneeFlex: percentile(a.knee, 0.95),
    n: Math.min(a.stance.length, a.swing.length),
    nStep: a.step.length,
  });

  // Large step-to-step changes mean the events are noise, not walking.
  const jitter = stepTime && changes.length ? median(changes) / stepTime : 0;

  const enough = stepTimes.length >= MIN_STEPS;
  const untrustworthy = seen.length > 0 && (quality < 0.7 || jitter > 0.2);
  const usable = !untrustworthy && enough;
  const swapped = swaps > 0;
  const sidesReliable = usable && !swapped && fps >= 12 && alternation >= 0.75;

  const problems = [];
  if (untrustworthy) problems.push('Tracking was unreliable, so no walking measurements are shown.');
  else if (!walkFrames) problems.push('No side-view walking found.');
  else if (!enough) problems.push(`Found ${stepTimes.length} usable step${stepTimes.length === 1 ? '' : 's'}. At least ${MIN_STEPS} are needed.`);
  if (usable && fps < 12) problems.push(`Low frame rate (${fps.toFixed(0)} per second). Timing is too coarse to compare sides.`);
  if (usable && swapped) problems.push('The tracker mixed up left and right, so the sides are not compared.');
  else if (usable && pairs >= 4 && alternation < 0.75) problems.push('Left and right legs could not be told apart, so the sides are not compared.');

  // What to change next time, most useful first. Only given when something went wrong.
  const share = (issue) => (seen.length ? seen.filter((f) => f.issue === issue).length / seen.length : 0);
  const shake = jumpiness(good);
  const tips = [];
  if (!usable || !sidesReliable) {
    if (frames.length && fps < 12) tips.push(`Only ${fps.toFixed(0)} pictures per second were captured; about 12 are needed. Close other apps and try again.`);
    if (seen.length < 0.3 * frames.length) tips.push('Look straight at them: they were out of view for most of the recording.');
    if (share('head') > 0.15) tips.push('Their head was cut off. Step back or look a little higher.');
    if (share('feet') > 0.15) tips.push('Their feet were cut off. Step back or look a little lower.');
    if (share('side') > 0.3) tips.push('They kept leaving the side of the view. Turn your head to follow, or stand further back.');
    if (shake > 8) tips.push('The picture jumped a lot. Lean on a wall or sit, and keep your head still.');
    if (!usable) tips.push('Ask them to walk back and forth the whole time, not just once past you.');
  }

  const none = blank();
  const sides = usable && !swapped;
  return {
    fps,
    steps: usable ? stepTimes.length : 0,
    found: stepTimes.length,
    strikes,
    passes: segs.length,
    detected: frames.length ? walkFrames / frames.length : 0,
    quality,
    shake,
    cadence: usable ? 60 / stepTime : null,
    stepTime: usable ? stepTime : null,
    left: side(sides ? acc.L : none),
    right: side(sides ? acc.R : none),
    trunkLean: usable ? median(lean) : null,
    sidesReliable,
    problems,
    tips,
  };
}

function blank() {
  return { stance: [], swing: [], step: [], stepLen: [], knee: [] };
}

// Larger over smaller, the symmetry ratio recommended by Patterson et al. 2010.
export function ratio(a, b) {
  if (!a || !b) return null;
  return Math.max(a, b) / Math.min(a, b);
}
