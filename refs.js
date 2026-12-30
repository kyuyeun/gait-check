// Every number here was read from the cited paper (or, for Bohannon, a University of
// Toronto reproduction of its table) on 29 December 2026.
import { ratio } from './gait.js?v=2';

export const AGES = ['20-29', '30-39', '40-49', '50-59', '60-69', '70-74', '75-79', '80-84', '85+'];

// Mean comfortable walking speed, m/s (Bohannon & Williams Andrews 2011).
const SPEED = {
  M: [1.36, 1.43, 1.43, 1.43, 1.34, 1.26, 1.26, 0.97, 0.97],
  F: [1.34, 1.34, 1.39, 1.31, 1.24, 1.13, 1.13, 0.94, 0.94],
};
// Cadence mean and SD, steps/min, ages 70+ only (Hollman et al. 2011, Table 3).
const CADENCE = {
  M: { '70-74': [102, 8], '75-79': [106, 10], '80-84': [103, 8], '85+': [102, 11] },
  F: { '70-74': [113, 20], '75-79': [114, 13], '80-84': [110, 9], '85+': [108, 10] },
};
// Healthy-adult symmetry cutoffs (Patterson et al. 2010, restated in Patterson et al. 2012).
export const CUTOFF = { stance: 1.05, swing: 1.06, stepLen: 1.08 };

export const SOURCES = [
  ['Studenski 2011, JAMA 305:50', 'Gait speed and survival, 34,485 adults 65+. 1.0 m/s or more: survival longer than expected. About 0.8: median.', '21205966'],
  ['Cruz-Jentoft 2019, Age Ageing 48:16', 'EWGSOP2: gait speed 0.8 m/s or less indicates severe sarcopenia when low muscle strength and quantity are also present.', '30312372'],
  ['Fritz & Lusardi 2009, J Geriatr Phys Ther 32:46', 'Walking speed as the "sixth vital sign".', '20039582'],
  ['Bohannon & Williams Andrews 2011, Physiotherapy 97:182', 'Normal walking speed by age and sex, 23,111 healthy adults.', '21820535'],
  ['Perera 2006, J Am Geriatr Soc 54:743', 'Change in gait speed: about 0.05 m/s is small but meaningful, 0.10 m/s substantial.', '16696738'],
  ['Hollman 2011, Gait Posture 34:111', 'Gait norms for healthy adults over 70.', '21531139'],
  ['Patterson 2010, Gait Posture 31:241', 'Symmetry ratio for step length, swing and stance time.', '19932621'],
  ['Zeni 2008, Gait Posture 27:710', 'Finding heel strike and toe-off from positions.', '17723303'],
  ['Stenum 2021, PLoS Comput Biol 17:e1008935', 'Video pose estimation vs motion capture, healthy adults, OpenPose: step time error 0.02 s; hip, knee, ankle 4.0, 5.6, 7.4 degrees. This app uses a different, smaller model that has not been validated.', '33891585'],
];

// Nothing about a person is assumed: both stay null until someone chooses them.
export const newPerson = () => ({ sex: null, age: null });

export const describePerson = ({ sex, age }) =>
  `${sex === 'M' ? 'Male' : sex === 'F' ? 'Female' : 'Sex not chosen'}, ${age ? `age ${age}` : 'age not chosen'}`;

// Says what the screen holds, never that a walk is fine: having no flag is not a finding.
export function headline({ flags, measured }) {
  if (flags) return `${flags} item${flags > 1 ? 's' : ''} to review`;
  return measured ? 'Walk measurements' : 'Not enough to measure';
}

export const EXPERIMENTAL = {
  title: 'Experimental: not for assessment',
  text: 'Not clinically validated. An unflagged result does not mean the walk is normal. Do not base any decision on it.',
};

// Everything that was not measured or not compared, each with its reason. r: the recording's
// result, or null when nothing was filmed.
export function skippedComparisons({ person, speed, r }) {
  const walked = r?.cadence != null;
  const unchosen = [!person.sex && 'sex', !person.age && 'age'].filter(Boolean).join(' and ');
  const out = [];
  if (speed == null) out.push('Speed: not timed.');
  else {
    if (unchosen) out.push(`Speed against average: ${unchosen} not chosen.`);
    if (!person.age) out.push('Older-adult speed cutoffs: age not chosen.');
  }
  if (!r) out.push('Rhythm and left against right: not filmed.');
  else if (!walked) out.push('Rhythm and left against right: recording not usable.');
  else {
    if (unchosen) out.push(`Cadence against average: ${unchosen} not chosen.`);
    else if (!CADENCE[person.sex]?.[person.age]) out.push('Cadence against average: no published range loaded for this age.');
    if (!r.sidesReliable) out.push('Left against right: the sides could not be measured reliably.');
    else {
      const thin = SIDES.filter(([, key, , count]) => ratio(r.left[key], r.right[key]) == null || !(r.left[count] >= 4 && r.right[count] >= 4));
      if (thin.length) out.push(`Left against right for ${thin.map(([name]) => name.toLowerCase()).join(', ')}: too few clean steps.`);
    }
  }
  return out;
}

export function speedReport(speed, patient) {
  const ageIndex = AGES.indexOf(patient.age); // -1 when not chosen
  const norm = SPEED[patient.sex]?.[ageIndex];
  const lines = [{
    title: `Speed ${speed.toFixed(2)} m/s`,
    text: norm
      ? `${Math.round((100 * speed) / norm)}% of the ${norm.toFixed(2)} m/s average for ${patient.sex === 'M' ? 'men' : 'women'} ${patient.age} (Bohannon 2011).`
      : 'Not compared with an average. That needs both sex and age range.',
  }];
  const flags = [];
  const change = { title: 'Tracking change', text: 'Between visits, 0.05 m/s is a small meaningful change and 0.10 m/s substantial (Perera 2006, older adults).' };
  if (ageIndex < 0) {
    lines.push({ title: 'Speed cutoffs not applied', text: 'The 0.8 and 1.0 m/s cutoffs come from older adults. Choose an age range to apply them.' }, change);
    return { lines, flags };
  }
  // Survival and sarcopenia evidence is from older adults.
  const oldEnough = ageIndex >= AGES.indexOf('60-69');
  if (speed <= 0.8) flags.push({
    title: 'Slow walking speed',
    text: oldEnough
      ? (speed < 0.6
        ? 'Below 0.6 m/s: proposed marker of higher likelihood of poor health and function (Studenski 2011).'
        : 'At or below 0.8 m/s: EWGSOP2 performance cutoff (Cruz-Jentoft 2019).')
      : 'At or below 0.8 m/s. The published cutoffs come from older adults; for this age it is far under average.',
    next: 'Screen fall risk, lower-limb strength and endurance.',
  });
  else if (speed < 1.0 && oldEnough) lines.push({ title: 'Between 0.8 and 1.0 m/s', text: 'Above the 0.8 cutoff, below the 1.0 m/s linked with better than expected survival after 65 (Studenski 2011).' });
  else if (speed >= 1.0 && oldEnough) lines.push({ title: '1.0 m/s or more', text: 'In adults 65+, linked with longer than expected survival (Studenski 2011).' });
  lines.push(change);
  return { lines, flags };
}

const fmt = (x, d = 2) => (x == null ? 'n/a' : x.toFixed(d));

const SIDES = [
  ['Stance time', 'stance', 's', 'n'],
  ['Swing time', 'swing', 's', 'n'],
  ['Step length', 'stepLen', 'leg lengths', 'nStep'],
];

export function gaitReport(r, patient) {
  const lines = [];
  const flags = [];
  const notes = r.problems.slice();

  if (r.cadence) {
    const c = CADENCE[patient.sex]?.[patient.age];
    lines.push({
      title: `Cadence ${Math.round(r.cadence)} steps/min`,
      text: c
        ? `Healthy ${patient.sex === 'M' ? 'men' : 'women'} ${patient.age}: ${c[0]} ± ${c[1]} (Hollman 2011).`
        : patient.sex && patient.age
          ? 'No reference range loaded for this age.'
          : 'Not compared. That needs sex and age (ranges start at 70).',
    });
    if (c && Math.abs(r.cadence - c[0]) > 2 * c[1]) flags.push({
      title: `Cadence ${r.cadence > c[0] ? 'high' : 'low'} for age`,
      text: 'More than 2 SD from the Hollman 2011 mean.',
      next: 'Recheck at self-selected pace; look for pain, fear of falling or a balance problem.',
    });
  }

  for (const [name, key, unit, count] of SIDES) {
    const L = r.left[key];
    const R = r.right[key];
    const q = ratio(L, R);
    if (q == null) continue;
    const enough = r.sidesReliable && r.left[count] >= 4 && r.right[count] >= 4;
    // A difference smaller than one video frame cannot be resolved.
    const resolvable = unit !== 's' || Math.abs(L - R) > 1 / r.fps;
    // Nor can one that the step-to-step scatter could explain (2.5 standard errors).
    const clear = Math.abs(L - R) > 2.5 * Math.hypot(r.left.err[key] ?? Infinity, r.right.err[key] ?? Infinity);
    const over = q > CUTOFF[key];
    lines.push({
      title: `${name} L ${fmt(L)} / R ${fmt(R)} ${unit === 's' ? 's' : ''}`.trim(),
      text: enough
        ? `Symmetry ratio ${fmt(q)} (healthy cutoff ${CUTOFF[key]}, Patterson 2010).${over && !(resolvable && clear) ? ' Over the cutoff, but too close to measurement error to call. Film again.' : ''}`
        : `Ratio ${fmt(q)}. Too few clean cycles to judge.`,
    });
    if (enough && resolvable && clear && over) flags.push({
      title: `${name} asymmetry`,
      text: `${L > R ? 'Left' : 'Right'} is longer, ratio ${fmt(q)}. The cutoff came from a pressure walkway, so confirm on a second recording.`,
      next: 'Ask about pain and history; compare strength and range of motion side to side.',
    });
  }

  const { kneeFlex: kl } = r.left;
  const { kneeFlex: kr } = r.right;
  if (kl != null || kr != null) lines.push({
    title: `Peak knee bend L ${fmt(kl, 0)}° / R ${fmt(kr, 0)}°`,
    text: 'Rough estimate; the far leg is partly hidden. No pass/fail cutoff is applied. Film from both sides to compare.',
  });
  if (r.trunkLean != null) lines.push({
    title: `Trunk lean ${fmt(Math.abs(r.trunkLean), 0)}° ${r.trunkLean >= 0 ? 'forward' : 'backward'}`,
    text: 'Rough estimate; tilting your head changes it. No cutoff applied.',
  });
  return { lines, flags, notes };
}

export const NOT_ASSESSED = 'Not assessed: balance, side-to-side sway, hip drop, foot posture, pain, step-to-step variability, or any diagnosis.';
