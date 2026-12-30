// Every number here was read from the cited paper (or, for Bohannon, a University of
// Toronto reproduction of its table) on 29 December 2026.
import { ratio } from './gait.js?v=2';

export const AGES = ['20-29', '30-39', '40-49', '50-59', '60-69', '70-74', '75-79', '80-84', '85+'];

// Mean comfortable walking speed, m/s (Bohannon & Williams Andrews 2011).
const SPEED = {
  M: [1.36, 1.43, 1.43, 1.43, 1.34, 1.26, 1.26, 0.97, 0.97],
  F: [1.34, 1.34, 1.39, 1.31, 1.24, 1.13, 1.13, 0.94, 0.94],
};
// Cadence mean, steps/min, ages 70+ only (Hollman et al. 2011, Table 3).
const CADENCE = {
  M: { '70-74': 102, '75-79': 106, '80-84': 103, '85+': 102 },
  F: { '70-74': 113, '75-79': 114, '80-84': 110, '85+': 108 },
};

export const SOURCES = [
  ['Bohannon & Williams Andrews 2011, Physiotherapy 97:182', 'Average walking speed by age and sex, 23,111 healthy adults.', '21820535'],
  ['Hollman 2011, Gait Posture 34:111', 'Average cadence of healthy adults over 70.', '21531139'],
  ['Patterson 2010, Gait Posture 31:241', 'Symmetry ratio for step length, swing and stance time.', '19932621'],
  ['Zeni 2008, Gait Posture 27:710', 'Finding heel strike and toe-off from positions.', '17723303'],
  ['Stenum 2021, PLoS Comput Biol 17:e1008935', 'Video pose estimation vs motion capture, healthy adults, OpenPose: step time error 0.02 s; hip, knee, ankle 4.0, 5.6, 7.4 degrees. This app uses a different, smaller model that has not been validated.', '33891585'],
];

// Nothing about a person is assumed: both stay null until someone chooses them.
export const newPerson = () => ({ sex: null, age: null });

export const describePerson = ({ sex, age }) =>
  `${sex === 'M' ? 'Male' : sex === 'F' ? 'Female' : 'Sex not chosen'}, ${age ? `age ${age}` : 'age not chosen'}`;

// Says what the screen holds, never whether a walk is good or bad.
export const headline = (measured) => (measured ? 'Walk measurements' : 'Not enough to measure');

export const EXPERIMENTAL = {
  title: 'Experimental: not for assessment',
  text: 'Not clinically validated. These numbers do not show whether a walk is normal. Do not base any decision on them.',
};

// Everything that was not measured or not compared, each with its reason. r: the recording's
// result, or null when nothing was filmed.
export function skippedComparisons({ person, speed, r }) {
  const walked = r?.cadence != null;
  const unchosen = [!person.sex && 'sex', !person.age && 'age'].filter(Boolean).join(' and ');
  const out = [];
  if (speed == null) out.push('Speed: not timed.');
  else if (unchosen) out.push(`Speed against average: ${unchosen} not chosen.`);
  if (!r) out.push('Rhythm and left against right: not filmed.');
  else if (!walked) out.push('Rhythm and left against right: recording not usable.');
  else {
    if (unchosen) out.push(`Cadence against average: ${unchosen} not chosen.`);
    else if (!CADENCE[person.sex]?.[person.age]) out.push('Cadence against average: no average loaded for this age.');
    if (!r.sidesReliable) out.push('Left against right: the sides could not be measured reliably.');
    else {
      const thin = SIDES.filter(([, key, , count]) => ratio(r.left[key], r.right[key]) == null || !(r.left[count] >= 4 && r.right[count] >= 4));
      if (thin.length) out.push(`Left against right for ${thin.map(([name]) => name.toLowerCase()).join(', ')}: too few clean steps.`);
    }
  }
  return out;
}

// The measured speed and, only if both were chosen, the published average. There are no
// cutoffs or health statements: the app is unvalidated, so they could read as findings.
export function speedReport(speed, patient) {
  const norm = SPEED[patient.sex]?.[AGES.indexOf(patient.age)];
  return {
    lines: [{
      title: `Speed ${speed.toFixed(2)} m/s`,
      text: norm
        ? `${Math.round((100 * speed) / norm)}% of the ${norm.toFixed(2)} m/s average for ${patient.sex === 'M' ? 'men' : 'women'} ${patient.age} (Bohannon 2011).`
        : 'Not compared with an average. That needs both sex and age range.',
    }],
  };
}

const fmt = (x, d = 2) => (x == null ? 'n/a' : x.toFixed(d));

const SIDES = [
  ['Stance time', 'stance', 's', 'n'],
  ['Swing time', 'swing', 's', 'n'],
  ['Step length', 'stepLen', 'leg lengths', 'nStep'],
];

// What was measured, never whether it is good or bad: no cutoffs, flags or advice.
// `quality` explains anything withheld because of the recording, or is null.
export function gaitReport(r, patient) {
  const lines = [];
  const quality = r.problems.length ? {
    title: r.cadence ? 'Recording quality: partly usable' : 'Recording quality: not usable',
    text: `${r.problems.join(' ')} This is about the recording and the tracking, not about how the person walks.`,
  } : null;

  if (r.cadence) {
    const average = CADENCE[patient.sex]?.[patient.age];
    lines.push({
      title: `Cadence ${Math.round(r.cadence)} steps/min`,
      text: average
        ? `The average for ${patient.sex === 'M' ? 'men' : 'women'} ${patient.age} is ${average} (Hollman 2011).`
        : patient.sex && patient.age
          ? 'Not compared with an average. None is loaded for this age.'
          : 'Not compared with an average. That needs sex and age (averages start at 70).',
    });
  }

  for (const [name, key, unit, count] of SIDES) {
    const L = r.left[key];
    const R = r.right[key];
    const q = ratio(L, R);
    // Too few clean steps: left out here and named under "Not compared".
    if (q == null || !(r.left[count] >= 4 && r.right[count] >= 4)) continue;
    // A difference shorter than one video frame, or that the step-to-step scatter could
    // explain (2.5 standard errors), cannot be told from no difference.
    const real = (unit !== 's' || Math.abs(L - R) > 1 / r.fps) &&
      Math.abs(L - R) > 2.5 * Math.hypot(r.left.err[key] ?? Infinity, r.right.err[key] ?? Infinity);
    lines.push({
      title: `${name} L ${fmt(L)} / R ${fmt(R)} ${unit === 's' ? 's' : ''}`.trim(),
      text: `Ratio ${fmt(q)}; 1.00 means equal.${real ? '' : ' Any difference is within measurement error.'}`,
    });
  }

  const { kneeFlex: kl } = r.left;
  const { kneeFlex: kr } = r.right;
  if (kl != null || kr != null) lines.push({
    title: `Peak knee bend L ${fmt(kl, 0)}° / R ${fmt(kr, 0)}°`,
    text: 'Rough estimate; the far leg is partly hidden. Film from both sides to compare.',
  });
  if (r.trunkLean != null) lines.push({
    title: `Trunk lean ${fmt(Math.abs(r.trunkLean), 0)}° ${r.trunkLean >= 0 ? 'forward' : 'backward'}`,
    text: 'Rough estimate; tilting your head changes it.',
  });
  return { lines, quality };
}

export const NOT_ASSESSED = 'Not assessed: balance, side-to-side sway, hip drop, foot posture, pain, step-to-step variability, or any diagnosis.';
