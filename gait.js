// Side-view gait measurements from pose landmarks. Pure functions, no DOM.
// Gait events follow the coordinate method of Zeni et al. 2008: heel strike is the
// heel's furthest point ahead of the hips, toe-off the toe's furthest point behind.

export const LM = {
  L: { shoulder: 11, hip: 23, knee: 25, ankle: 27, heel: 29, toe: 31 },
  R: { shoulder: 12, hip: 24, knee: 26, ankle: 28, heel: 30, toe: 32 },
};

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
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

// frame: { t: seconds, lm: 33 landmarks in normalized image coords | null, w, h }
function toPixels(f) {
  if (!f.lm) return null;
  const p = f.lm.map((q) => ({ x: q.x * f.w, y: q.y * f.h, v: q.visibility ?? 1 }));
  const core = [23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
  if (mean(core.map((i) => p[i].v)) < 0.5) return null;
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
  const inFrame = [0, 11, 12, ...core].every((i) => f.lm[i].x > -0.01 && f.lm[i].x < 1.01 && f.lm[i].y > 0 && f.lm[i].y < 1);
  const torso = Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y) / leg;
  const upright = Math.max(p[27].y, p[28].y) - hip.y > 0.75 * leg && shoulder.y < hip.y;
  const knees = ['L', 'R'].every((s) => 180 - angle(p[LM[s].hip], p[LM[s].knee], p[LM[s].ankle]) < 100);
  return { t: f.t, p, hip, shoulder, leg, facing, ok: inFrame && upright && knees && torso > 0.35 && torso < 0.95 };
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

export function analyze(frames) {
  const seen = frames.map(toPixels).filter(Boolean);
  const good = usableFrames(seen);
  const quality = seen.length ? good.length / seen.length : 0;
  const segs = segments(good);
  const acc = { L: blank(), R: blank() };
  const stepTimes = [];
  const lean = [];
  let strikes = 0;
  let alternating = 0;
  let pairs = 0;

  for (const seg of segs) {
    const fs = seg.frames;
    const t = fs.map((f) => f.t);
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
      if (dt > 0.25 && dt < 1.2) {
        stepTimes.push(dt);
        acc[events[i].side].step.push(dt);
      }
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
    kneeFlex: percentile(a.knee, 0.95),
    n: Math.min(a.stance.length, a.swing.length),
    nStep: a.step.length,
  });

  // Typical distance of each side's step times from their own median. Large values
  // mean the events are noise, not walking.
  const jitter = Math.max(...['L', 'R'].map((s) => {
    const m = median(acc[s].step);
    return m ? median(acc[s].step.map((x) => Math.abs(x - m))) / m : 0;
  }));

  const problems = [];
  const untrustworthy = seen.length > 0 && (quality < 0.7 || jitter > 0.2);
  if (untrustworthy) problems.push('Tracking was unreliable, so no walking measurements are shown. Film again: side view, head to feet in frame, good light, nothing in front of the legs, one person.');
  else if (!walkFrames) problems.push('No side-view walking found. Keep the whole body, including feet, in view.');
  else if (stepTimes.length < 4) problems.push(`Only ${stepTimes.length} usable steps. Capture at least 4; more is better.`);
  if (!untrustworthy && walkFrames && fps < 12) problems.push(`Low frame rate (${fps.toFixed(0)} per second). Timing is too coarse to judge symmetry.`);
  if (!untrustworthy && pairs >= 4 && alternation < 0.75) problems.push('Left and right legs could not be told apart reliably.');

  const usable = !untrustworthy && stepTimes.length >= 4;
  const none = blank();
  return {
    fps,
    steps: usable ? stepTimes.length : 0,
    strikes,
    passes: segs.length,
    detected: frames.length ? walkFrames / frames.length : 0,
    quality,
    cadence: usable ? 60 / stepTime : null,
    stepTime: usable ? stepTime : null,
    left: side(usable ? acc.L : none),
    right: side(usable ? acc.R : none),
    trunkLean: usable ? median(lean) : null,
    sidesReliable: usable && fps >= 12 && alternation >= 0.75,
    problems,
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
