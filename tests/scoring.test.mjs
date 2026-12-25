import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  pslFromRaw,
  scoreFace,
  eloDelta,
  tierForElo,
  rankProfiles,
  medianScores,
  compositeOf,
  judgeDuel,
  stabilityOf,
  METRIC_WEIGHTS,
  CHIN_DROP_IDEAL,
  DRAW_BAND,
  MIN_CALL_CONFIDENCE,
  TIERS,
  START_ELO,
  __internals,
} from "../js/scoring.js";

/** Real MediaPipe output for the two bundled demo photos (see the fixture's note). */
const DEMO = JSON.parse(readFileSync(new URL("./fixtures/demo-landmarks.json", import.meta.url), "utf8"));
const demoFace = (name) => {
  const face = DEMO.faces.find((f) => f.name === name);
  return {
    landmarks: face.landmarks.map(([x, y, z]) => ({ x, y, z })),
    frame: { width: face.width, height: face.height },
  };
};

/**
 * Rigidly rotate a landmark set about its centroid, in pixel space: yaw about
 * the vertical axis, then pitch about the horizontal one (positive tips the
 * chin toward the chest), then roll in the image plane.
 */
function turnHead(landmarks, { width, height }, { yaw = 0, pitch = 0, roll = 0 }) {
  const points = landmarks.map((p) => ({ x: p.x * width, y: p.y * height, z: (p.z || 0) * width }));
  const c = { x: 0, y: 0, z: 0 };
  for (const p of points) {
    c.x += p.x / points.length;
    c.y += p.y / points.length;
    c.z += p.z / points.length;
  }
  const [ry, rx, rz] = [yaw, pitch, roll].map((deg) => (deg * Math.PI) / 180);
  return points.map((p) => {
    const x = p.x - c.x;
    const y = p.y - c.y;
    const z = p.z - c.z;
    const x1 = x * Math.cos(ry) + z * Math.sin(ry);
    const z1 = -x * Math.sin(ry) + z * Math.cos(ry);
    const y2 = y * Math.cos(rx) - z1 * Math.sin(rx);
    const z2 = y * Math.sin(rx) + z1 * Math.cos(rx);
    const x3 = x1 * Math.cos(rz) - y2 * Math.sin(rz);
    const y3 = x1 * Math.sin(rz) + y2 * Math.cos(rz);
    return { x: (x3 + c.x) / width, y: (y3 + c.y) / height, z: (z2 + c.z) / width };
  });
}

/** Deterministic Gaussian noise for synthetic scans. */
function gaussian(seed) {
  let t = seed >>> 0;
  const uniform = () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(uniform() || 1e-12)) * Math.cos(2 * Math.PI * uniform());
}

/** A per-frame sample with all four subgrades at `value`. */
const flatSample = (value, frame) => ({
  symmetry: value,
  jaw: value,
  eyes: value,
  harmony: value,
  psl: pslFromRaw(value),
  frame,
  details: {},
});

test("PSL curve is bounded, monotonic, and keeps the nines rare", () => {
  assert.equal(pslFromRaw(-50), 1);
  assert.equal(pslFromRaw(0), 1);
  assert.equal(pslFromRaw(100), 10);
  assert.equal(pslFromRaw(1000), 10);

  // Real scans bunch up between raw 75 and 95, and the scale is harsh about
  // it: an ordinary face (85) reads 5.5, a weak one (80) 4.5, raw 75 is in
  // the threes, the synthetic demo faces (90.8 and 95.0) stay out of the
  // nines, and a 9 takes a near-flawless 98.
  const near = (raw, psl) => assert.ok(Math.abs(pslFromRaw(raw) - psl) < 0.05, `raw ${raw}: ${pslFromRaw(raw)} vs ${psl}`);
  near(75, 3.7);
  near(80, 4.5);
  near(85, 5.5);
  near(90.8, 6.9);
  near(95, 8.0);
  near(98, 9.0);
  assert.ok(pslFromRaw(97.9) < 9, `raw 97.9 reads ${pslFromRaw(97.9)}`);

  // Each raw point is worth at least as much PSL as the one below it, so
  // climbing gets harder toward the top.
  let previous = -Infinity;
  let previousStep = 0;
  for (let raw = 0; raw <= 100; raw += 1) {
    const value = pslFromRaw(raw);
    assert.ok(value >= 1 && value <= 10, `raw ${raw} out of range`);
    assert.ok(value >= previous, `raw ${raw} broke monotonicity`);
    if (raw > 0) {
      const step = value - previous;
      assert.ok(step >= previousStep - 1e-9, `raw ${raw}: step ${step} after ${previousStep}`);
      previousStep = step;
    }
    previous = value;
  }
});

test("standard Elo is zero-sum with a bounded margin multiplier", () => {
  const even = eloDelta(1000, 1000, 1);
  assert.equal(even.deltaA, 12);
  assert.equal(even.deltaB, -12);
  assert.equal(even.expectedA, 0.5);

  const draw = eloDelta(1000, 1000, 0.5);
  assert.equal(draw.deltaA, 0);

  const margin = eloDelta(1000, 1000, 1, { margin: 5 });
  assert.ok(margin.deltaA > even.deltaA);
  assert.ok(margin.deltaA <= 24 * 1.6 * 0.5 + 0.5);
  assert.equal(margin.deltaA + margin.deltaB, 0);

  // Matches the published example swings: a +400 upset won by 2.0 PSL pays
  // +27, and losing that same matchup costs the mirror-image -27.
  assert.equal(eloDelta(1000, 1400, 1, { margin: 2 }).deltaA, 27);
  assert.equal(eloDelta(1400, 1000, 0, { margin: 2 }).deltaA, -27);
});

test("Elo favors the higher-rated fighter less when they win", () => {
  const expected = eloDelta(1400, 1000, 1);
  assert.ok(expected.expectedA > 0.85);
  const upset = eloDelta(1000, 1400, 1);
  assert.ok(upset.deltaA > expected.deltaA);
  assert.equal(upset.deltaB, -upset.deltaA);
});

test("tier bands match the observed ladder", () => {
  const cases = [
    [-50, "Molecule"],
    [-1, "Molecule"],
    [0, "Sub3"],
    [1, "Sub3"],
    [500, "Sub3"],
    [501, "LTN"],
    [START_ELO, "LTN"],
    [1001, "MTN"],
    [2500, "MTN"],
    [2501, "HTN"],
    [5000, "HTN"],
    [5001, "Chadlite"],
    [19999, "Chadlite"],
    [20000, "Chad"],
    [20001, "Chad"],
  ];
  for (const [elo, name] of cases) assert.equal(tierForElo(elo).name, name, `elo ${elo}`);
  assert.equal(TIERS.filter((tier) => tier.positional).length, 2);
});

test("positional bands only certify with enough local profiles", () => {
  assert.equal(tierForElo(30000, { rank: 1, total: 19 }).name, "Chad");
  assert.equal(tierForElo(30000, { rank: 1, total: 20 }).name, "Adam");
  assert.equal(tierForElo(30000, { rank: 5, total: 150 }).name, "Adam");
  assert.equal(tierForElo(30000, { rank: 50, total: 150 }).name, "Slayer");
  assert.equal(tierForElo(30000, { rank: 150, total: 150 }).name, "Chad");
});

test("rankProfiles sorts by Elo, then wins, then name", () => {
  const ranked = rankProfiles([
    { id: "a", name: "ZED", elo: 1100, wins: 1 },
    { id: "b", name: "AMY", elo: 1200, wins: 0 },
    { id: "c", name: "BO", elo: 1100, wins: 3 },
  ]);
  assert.deepEqual(
    ranked.map((profile) => profile.id),
    ["b", "c", "a"],
  );
  assert.deepEqual(
    ranked.map((profile) => profile.rank),
    [1, 2, 3],
  );
});

test("medianScores takes per-metric medians and rebuilds the composite", () => {
  const sample = (symmetry, jaw, eyes, harmony) => ({
    symmetry,
    jaw,
    eyes,
    harmony,
    psl: 5,
    details: {},
  });
  const result = medianScores([
    sample(80, 60, 50, 40),
    sample(90, 70, 60, 50),
    sample(100, 80, 70, 60),
  ]);

  assert.equal(result.symmetry, 90);
  assert.equal(result.jaw, 70);
  assert.equal(result.eyes, 60);
  assert.equal(result.harmony, 50);
  assert.ok(Math.abs(result.raw - 68.6) < 1e-9);
  assert.ok(result.psl > 1 && result.psl < 10);
  assert.equal(result.sampleCount, 3);
  assert.equal(result.dominant.key, "symmetry");
  assert.equal(result.flaw.key, "harmony");
  assert.ok(result.stability > 0);
  assert.equal(medianScores([]), null);

  // Subgrades sit on the PSL curve: each is pslFromRaw(median raw).
  const onCurve = (raw) => Math.round(pslFromRaw(raw) * 10) / 10;
  assert.equal(result.subPsl.symmetry, onCurve(90));
  assert.equal(result.subPsl.jaw, onCurve(70));
  assert.equal(result.subPsl.eyes, onCurve(60));
  assert.equal(result.subPsl.harmony, onCurve(50));

  // For a real face's spread of subgrades, their weighted average lands close
  // to the headline PSL. (The curve bends, so a 50–90 spread like the one
  // above drifts further.)
  const real = medianScores([sample(92, 88, 85, 80)]);
  const weightedSubPsl =
    real.subPsl.symmetry * METRIC_WEIGHTS.symmetry +
    real.subPsl.jaw * METRIC_WEIGHTS.jaw +
    real.subPsl.eyes * METRIC_WEIGHTS.eyes +
    real.subPsl.harmony * METRIC_WEIGHTS.harmony;
  assert.ok(Math.abs(weightedSubPsl - real.psl) < 0.2, `weighted subPsl ${weightedSubPsl} vs psl ${real.psl}`);
});

test("medianScores lets larger samples outweigh smaller ones", () => {
  const sample = (symmetry, weight) => ({
    symmetry,
    jaw: 50,
    eyes: 50,
    harmony: 50,
    psl: 5,
    weight,
    details: {},
  });
  assert.equal(medianScores([sample(40, 1), sample(60, 1), sample(90, 1)]).symmetry, 60);
  // The 90 frame carries most of the weight (bigger face in frame), so the
  // weighted median lands on it instead of the middle sample.
  assert.equal(medianScores([sample(40, 1), sample(60, 1), sample(90, 5)]).symmetry, 90);
});

function syntheticFace() {
  const pts = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  const set = (i, x, y) => {
    pts[i] = { x, y, z: 0 };
  };
  set(10, 0.5, 0.08); // forehead
  set(152, 0.5, 0.92); // chin
  set(234, 0.3, 0.52); // right cheek
  set(454, 0.7, 0.52); // left cheek
  set(172, 0.36, 0.78); // right jaw
  set(397, 0.64, 0.78); // left jaw
  set(132, 0.335, 0.66);
  set(361, 0.665, 0.66);
  set(168, 0.5, 0.48); // nose bridge
  set(2, 0.5, 0.62); // nose bottom
  set(129, 0.465, 0.6);
  set(358, 0.535, 0.6);
  set(33, 0.38, 0.4); // right eye outer
  set(133, 0.465, 0.425); // right eye inner
  set(362, 0.535, 0.425); // left eye inner
  set(263, 0.62, 0.4); // left eye outer
  set(159, 0.42, 0.382);
  set(386, 0.58, 0.382);
  set(145, 0.42, 0.432);
  set(374, 0.58, 0.432);
  set(468, 0.425, 0.41); // right iris
  set(473, 0.575, 0.41); // left iris
  set(61, 0.43, 0.74); // right mouth
  set(291, 0.57, 0.74); // left mouth
  set(13, 0.5, 0.725);
  set(14, 0.5, 0.765);
  const mirrorPairs = [
    [58, 288, 0.355, 0.5], [93, 323, 0.33, 0.47], [127, 356, 0.345, 0.32],
    [70, 300, 0.375, 0.3], [63, 293, 0.41, 0.27], [105, 334, 0.44, 0.24],
    [66, 296, 0.39, 0.245], [50, 280, 0.385, 0.28], [46, 276, 0.415, 0.29],
    [205, 425, 0.34, 0.55], [207, 427, 0.335, 0.6], [187, 411, 0.355, 0.63],
    [123, 352, 0.455, 0.55], [117, 346, 0.46, 0.585], [118, 347, 0.462, 0.6],
    [101, 330, 0.44, 0.6], [142, 372, 0.435, 0.675], [55, 285, 0.43, 0.665],
    [65, 295, 0.395, 0.685], [52, 282, 0.405, 0.7], [35, 265, 0.365, 0.395],
    [31, 261, 0.375, 0.41],
  ];
  for (const [l, r, x, y] of mirrorPairs) {
    set(l, x, y);
    set(r, 1 - x, y);
  }
  return pts;
}

function rolledFace(pts, deg) {
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return pts.map((p) => {
    const dx = p.x - 0.5;
    const dy = p.y - 0.5;
    return { x: 0.5 + dx * c - dy * s, y: 0.5 + dx * s + dy * c, z: p.z || 0 };
  });
}

test("scores are invariant to head roll", () => {
  const frame = { width: 1000, height: 1000 };
  const base = scoreFace(syntheticFace(), frame);
  for (const deg of [-14, 12]) {
    const rolled = scoreFace(rolledFace(syntheticFace(), deg), frame);
    assert.ok(Math.abs(rolled.eyes - base.eyes) < 2, `eyes ${rolled.eyes} vs ${base.eyes} at ${deg}deg`);
    assert.ok(Math.abs(rolled.harmony - base.harmony) < 2, `harmony ${rolled.harmony} vs ${base.harmony} at ${deg}deg`);
    assert.ok(Math.abs(rolled.jaw - base.jaw) < 2, `jaw ${rolled.jaw} vs ${base.jaw} at ${deg}deg`);
    assert.ok(Math.abs(rolled.psl - base.psl) < 0.25, `psl ${rolled.psl} vs ${base.psl} at ${deg}deg`);
  }
});

test("scoreFace reports mouth openness for expression gating", () => {
  const score = scoreFace(syntheticFace(), { width: 1000, height: 1000 });
  assert.ok(score.details.mouthOpen > 0.2 && score.details.mouthOpen < 0.4, `mouthOpen ${score.details.mouthOpen}`);
  assert.ok(Number.isFinite(score.details.canthalTilt));
  assert.ok(Number.isFinite(score.details.gonial));
});

test("metric weights sum to one", () => {
  const total = Object.values(METRIC_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
});

test("stability falls as per-frame scores spread", () => {
  const scores = (value) => [{ psl: value }, { psl: value }, { psl: value }];
  assert.equal(stabilityOf(scores(6)), 100);
  const noisy = stabilityOf([{ psl: 3 }, { psl: 6 }, { psl: 9 }]);
  assert.ok(noisy < 100);
  assert.ok(noisy >= 0);
});

/* ------------------------------------------------------------------ */
/* Pose: real MediaPipe meshes                                         */
/* ------------------------------------------------------------------ */

test("grades do not move when a real face turns or tilts its head", () => {
  // Before the face frame, chin angle alone moved the frontal demo face from
  // 7.5 to 8.2 PSL across ±10° of pitch, and 20° of yaw stretched its face
  // ratio toward the "golden" ideal.
  const poses = [
    { yaw: 20 },
    { yaw: -20 },
    { pitch: 12 },
    { pitch: -12 },
    { yaw: 15, pitch: 10 },
    { yaw: -12, pitch: -8, roll: 10 },
  ];
  for (const name of ["frontal", "turned"]) {
    const { landmarks, frame } = demoFace(name);
    const base = scoreFace(landmarks, frame);
    for (const pose of poses) {
      const moved = scoreFace(turnHead(landmarks, frame, pose), frame);
      const label = `${name} ${JSON.stringify(pose)}`;
      for (const key of ["symmetry", "jaw", "eyes", "harmony"]) {
        assert.ok(Math.abs(moved[key] - base[key]) <= 0.3, `${label}: ${key} ${moved[key]} vs ${base[key]}`);
      }
      assert.ok(Math.abs(moved.psl - base.psl) <= 0.1 + 1e-9, `${label}: psl ${moved.psl} vs ${base.psl}`);
    }
  }
});

test("pose readout tracks the head, not the face", () => {
  const { landmarks, frame } = demoFace("frontal");
  const base = scoreFace(landmarks, frame).details;
  assert.ok(Math.abs(base.yaw) < 3, `frontal yaw ${base.yaw}`);
  assert.ok(Math.abs(base.roll) < 3, `frontal roll ${base.roll}`);
  const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1, `${label}: ${actual} vs ${expected}`);
  near(scoreFace(turnHead(landmarks, frame, { yaw: 20 }), frame).details.yaw, base.yaw + 20, "yaw +20");
  near(scoreFace(turnHead(landmarks, frame, { pitch: 10 }), frame).details.pitch, base.pitch + 10, "pitch +10");
  near(scoreFace(turnHead(landmarks, frame, { roll: -12 }), frame).details.roll, base.roll - 12, "roll -12");

  // The second demo subject is turned about 18° and rolled about 9°. The old
  // nose-offset yaw check read her as nearly frontal because roll cancelled
  // the offset.
  const turned = scoreFace(demoFace("turned").landmarks, demoFace("turned").frame).details;
  assert.ok(Math.abs(turned.yaw) > 12 && Math.abs(turned.yaw) < 25, `turned yaw ${turned.yaw}`);
  assert.ok(Math.abs(turned.roll) > 5, `turned roll ${turned.roll}`);
});

test("one bad landmark cannot tilt the mirror plane", () => {
  const { landmarks, frame } = demoFace("frontal");
  const base = scoreFace(landmarks, frame);
  // Hair falls over one brow: drag a brow landmark well off the face.
  const occluded = landmarks.map((p, i) => (i === 105 ? { x: p.x + 0.05, y: p.y + 0.04, z: p.z } : p));
  const hit = scoreFace(occluded, frame);
  assert.ok(base.symmetry - hit.symmetry < 2, `symmetry ${hit.symmetry} vs ${base.symmetry}`);
  assert.ok(Math.abs(hit.details.yaw - base.details.yaw) < 0.5, `yaw ${hit.details.yaw} vs ${base.details.yaw}`);
  assert.ok(Math.abs(hit.details.roll - base.details.roll) < 0.5, `roll ${hit.details.roll} vs ${base.details.roll}`);
});

/* ------------------------------------------------------------------ */
/* Calibration against real meshes                                     */
/* ------------------------------------------------------------------ */

test("real faces read near the chin-drop ideal, so SOFT JAW is not the default leak", () => {
  // MediaPipe's jaw-corner landmarks sit near the gonion, so real faces read
  // a chin drop around 0.20–0.22. At the old ideal of 0.135 both demo faces
  // lost most of that term and leaked SOFT JAW whatever their jaw looked like.
  for (const name of ["frontal", "turned"]) {
    const { landmarks, frame } = demoFace(name);
    const score = scoreFace(landmarks, frame);
    const drop = score.details.chinDrop;
    assert.ok(Math.abs(drop - CHIN_DROP_IDEAL) <= 0.02, `${name}: chin drop ${drop} vs ideal ${CHIN_DROP_IDEAL}`);
    assert.notEqual(score.flaw.key, "jaw", `${name}: jaw ${score.jaw} is the leak again`);
  }
});

/* ------------------------------------------------------------------ */
/* Duel verdict                                                        */
/* ------------------------------------------------------------------ */

test("compositeOf is exactly the score medianScores reports", () => {
  const noise = gaussian(3);
  const samples = Array.from({ length: 25 }, (_, f) => ({
    symmetry: 80 + noise() * 5,
    jaw: 70 + noise() * 5,
    eyes: 75 + noise() * 5,
    harmony: 72 + noise() * 5,
    psl: 6,
    weight: 1 + (f % 3) * 0.2,
    details: {},
  }));
  const composite = compositeOf(samples);
  const full = medianScores(samples);
  assert.equal(composite.raw, full.raw);
  assert.equal(composite.psl, full.psl);
  assert.equal(compositeOf([]), null);

  // The bootstrap's fast path (draw counts over a pre-sorted order) must land
  // on exactly what compositeOf gives for the expanded resample.
  const resample = __internals.compositeResampler(samples);
  const draw = gaussian(19);
  for (let trial = 0; trial < 50; trial += 1) {
    const counts = samples.map(() => Math.max(0, Math.round(1 + draw())));
    if (!counts.some(Boolean)) continue;
    const expanded = samples.flatMap((sample, i) => Array(counts[i]).fill(sample));
    assert.equal(resample(counts), compositeOf(expanded).psl, `trial ${trial}`);
  }
  assert.equal(resample(samples.map(() => 0)), null);
});

test("judgeDuel calls a clear mog with high confidence", () => {
  const noise = gaussian(7);
  const a = Array.from({ length: 48 }, (_, f) => flatSample(82 + noise() * 3, f));
  const b = Array.from({ length: 48 }, (_, f) => flatSample(70 + noise() * 3, f));
  const verdict = judgeDuel(a, b);
  assert.equal(verdict.winner, "a");
  assert.equal(verdict.call, "mog");
  assert.equal(verdict.leader, "a");
  assert.ok(verdict.confidence >= 0.99, `confidence ${verdict.confidence}`);
  assert.equal(verdict.margin, Math.abs(verdict.diff));
  assert.equal(verdict.diff, Math.round((Math.round(verdict.pslA * 10) - Math.round(verdict.pslB * 10))) / 10);
  assert.ok(verdict.interval[0] > 0 && verdict.interval[0] <= verdict.interval[1], `interval ${verdict.interval}`);

  const swapped = judgeDuel(b, a);
  assert.equal(swapped.winner, "b");
  assert.equal(swapped.margin, verdict.margin);
  assert.equal(swapped.confidence, verdict.confidence);
});

test("judgeDuel will not certify a lead that lives inside scan noise", () => {
  // Player A's face flickers between two states for the whole scan (a smile
  // that comes and goes): half the frames grade 90, half 62. Player B holds
  // steady at 76. The medians put B 1.4 PSL ahead, but re-running the same
  // footage is a coin flip, so nobody gets mogged.
  const a = Array.from({ length: 40 }, (_, f) => flatSample(Math.floor(f / 5) % 2 ? 90 : 62, f));
  const b = Array.from({ length: 40 }, (_, f) => flatSample(76, f));
  const verdict = judgeDuel(a, b);
  assert.ok(verdict.margin > 1, `margin ${verdict.margin}`);
  assert.equal(verdict.leader, "b");
  assert.ok(verdict.confidence < MIN_CALL_CONFIDENCE, `confidence ${verdict.confidence}`);
  assert.equal(verdict.call, "noise");
  assert.equal(verdict.winner, "draw");
});

test("judgeDuel treats a displayed gap inside the draw band as even", () => {
  // 5.74 vs 5.64 PSL displays as 5.7 vs 5.6: a 0.1 gap is a draw even though
  // every resample agrees on who is ahead.
  const a = Array.from({ length: 30 }, (_, f) => flatSample(86.0, f));
  const b = Array.from({ length: 30 }, (_, f) => flatSample(85.6, f));
  const verdict = judgeDuel(a, b);
  assert.equal(verdict.margin, 0.1);
  assert.ok(verdict.margin <= DRAW_BAND);
  assert.equal(verdict.confidence, 1);
  assert.equal(verdict.call, "even");
  assert.equal(verdict.winner, "draw");
});

test("judgeDuel is deterministic and pairs samples by frame, not by order", () => {
  const noise = gaussian(11);
  const a = Array.from({ length: 36 }, (_, f) => flatSample(74 + noise() * 6, f));
  const b = Array.from({ length: 36 }, (_, f) => flatSample(72 + noise() * 6, f));
  const first = judgeDuel(a, b);
  assert.deepEqual(judgeDuel(a, b), first);
  assert.deepEqual(judgeDuel(a, [...b].reverse()), first);
  assert.equal(judgeDuel([], b), null);
});

test("a duel between the real demo faces is decided by the faces, not the angle", () => {
  // Two simulated 40-frame scans with sub-pixel tracker jitter. The frontal
  // subject nods through ±12° of pitch the whole time; the turned subject
  // holds still at her natural 18° of yaw.
  const jitter = gaussian(5);
  const scan = (name, poseAt) => {
    const { landmarks, frame } = demoFace(name);
    return Array.from({ length: 40 }, (_, f) => {
      const moved = turnHead(landmarks, frame, poseAt(f));
      const noisy = moved.map((p) => ({ x: p.x + jitter() * 0.0003, y: p.y + jitter() * 0.0003, z: p.z + jitter() * 0.0003 }));
      return { ...scoreFace(noisy, frame), frame: f };
    });
  };
  const nodding = scan("frontal", (f) => ({ pitch: 12 * Math.sin(f / 3) }));
  const still = scan("turned", () => ({}));
  const restingFrontal = scoreFace(demoFace("frontal").landmarks, demoFace("frontal").frame);
  assert.ok(
    Math.abs(compositeOf(nodding).psl - restingFrontal.psl) < 0.15,
    `nodding ${compositeOf(nodding).psl} vs resting ${restingFrontal.psl}`,
  );

  const verdict = judgeDuel(nodding, still);
  assert.equal(verdict.winner, "a");
  assert.equal(verdict.call, "mog");
  assert.ok(verdict.confidence > 0.9, `confidence ${verdict.confidence}`);
});
