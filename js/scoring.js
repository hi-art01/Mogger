/**
 * OMOGGLE — scoring core.
 *
 * Pure functions only: no DOM, no MediaPipe. Given one face's 478 normalized
 * landmarks, produce the four subgrades and the PSL-style composite used by
 * the app; given two scans' per-frame samples, judge the duel. All distances
 * are converted to pixels so aspect ratio cannot distort a ratio.
 *
 * Every ratio and angle is read in the face's own 3D frame, not the image:
 * the landmarks are rotated so the face looks straight down the lens before
 * anything is measured. Head yaw, pitch and roll change the pose readout, not
 * the grade, so angling your chin is not a way to mog someone.
 *
 * The model is an original implementation of the four metrics publicly
 * described for Omoggle-style face battles: symmetry, jawline definition,
 * eye area (canthal tilt + eye aspect ratio + spacing), and golden-ratio
 * harmony. It is for entertainment, not diagnosis.
 */

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dot = (a, b) => a.x * b.x + a.y * b.y;

function angleAt(a, b, c) {
  const v1 = { x: a.x - b.x, y: a.y - b.y };
  const v2 = { x: c.x - b.x, y: c.y - b.y };
  const m1 = Math.hypot(v1.x, v1.y);
  const m2 = Math.hypot(v2.x, v2.y);
  if (!m1 || !m2) return 0;
  const cos = clamp(dot(v1, v2) / (m1 * m2), -1, 1);
  return (Math.acos(cos) * 180) / Math.PI;
}

function distanceToLine(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!len) return 0;
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
}

/** Gaussian closeness score: 100 at `ideal`, falling off by `sigma`. */
function closeness(value, ideal, sigma) {
  const z = (value - ideal) / sigma;
  return clamp(100 * Math.exp(-0.5 * z * z), 0, 100);
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

function mean(values) {
  const clean = values.filter(Number.isFinite);
  return clean.length ? clean.reduce((a, b) => a + b, 0) / clean.length : null;
}

function stddev(values) {
  const avg = mean(values);
  if (avg == null) return null;
  const clean = values.filter(Number.isFinite);
  return Math.sqrt(clean.reduce((sum, v) => sum + (v - avg) ** 2, 0) / clean.length);
}

const sub3 = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot3 = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const scale3 = (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const cross3 = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const toDeg = (rad) => (rad * 180) / Math.PI;

function unit3(v) {
  const length = Math.hypot(v.x, v.y, v.z);
  return length > 1e-9 ? scale3(v, 1 / length) : null;
}

/** Dominant eigenvector of a symmetric positive semi-definite 3×3 matrix. */
function dominantAxis(m, start) {
  let v = start;
  for (let i = 0; i < 60; i += 1) {
    const next = unit3({
      x: m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z,
      y: m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z,
      z: m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z,
    });
    if (!next) break;
    v = next;
  }
  return v;
}

/** Small deterministic PRNG (mulberry32) so a bootstrap is reproducible. */
function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Landmark indices used by the model. */
export const LM = {
  forehead: 10,
  chin: 152,
  rightCheek: 234,
  leftCheek: 454,
  rightJaw: 172,
  leftJaw: 397,
  rightJawUpper: 132,
  leftJawUpper: 361,
  noseBridge: 168,
  noseBottom: 2,
  noseRight: 129,
  noseLeft: 358,
  rightEyeOuter: 33,
  rightEyeInner: 133,
  rightEyeUpper: 159,
  rightEyeLower: 145,
  leftEyeInner: 362,
  leftEyeOuter: 263,
  leftEyeUpper: 386,
  leftEyeLower: 374,
  rightIris: 468,
  leftIris: 473,
  rightMouth: 61,
  leftMouth: 291,
  upperLip: 13,
  lowerLip: 14,
};

/**
 * Bilateral pairs used for the symmetry score and the face frame, each as
 * [subject's right, subject's left, weight]. Weights favour the face oval.
 */
const SYMMETRY_PAIRS = [
  [33, 263, 1.15], // outer eyes
  [133, 362, 1.1], // inner eyes
  [159, 386, 0.8], // upper lids
  [145, 374, 0.8], // lower lids
  [61, 291, 1.0], // mouth corners
  [234, 454, 1.25], // cheek width
  [172, 397, 1.1], // jaw corners
  [132, 361, 0.9], // jaw upper
  [58, 288, 0.8], // cheekbones
  [93, 323, 0.6],
  [127, 356, 0.9], // temples
  [70, 300, 0.6],
  [63, 293, 0.6],
  [105, 334, 0.55],
  [66, 296, 0.55],
  [50, 280, 0.65],
  [46, 276, 0.55],
  [205, 425, 0.55],
  [207, 427, 0.5],
  [187, 411, 0.5],
  [123, 352, 0.6], // nose sides
  [117, 346, 0.55],
  [118, 347, 0.55],
  [101, 330, 0.55],
  [142, 372, 0.5],
  [55, 285, 0.55],
  [65, 295, 0.55],
  [52, 282, 0.5],
  [35, 265, 0.5],
  [31, 261, 0.45],
];

/**
 * Convert a landmark set to pixel points.
 * @param {Array<{x:number,y:number,z?:number}>} landmarks
 * @param {number} width
 * @param {number} height
 */
function toPoints(landmarks, width, height) {
  // MediaPipe's z is normalized like x, so bring it into the same pixel scale
  // before fitting a 3D symmetry plane. This keeps the metric honest when a
  // subject is standing at a slight angle instead of square to the camera.
  return landmarks.map((p) => ({ x: p.x * width, y: p.y * height, z: (p.z || 0) * width }));
}

/**
 * Least-squares mirror plane through bilateral landmark pairs.
 *
 * Reflecting one side of a pair across the plane (n, c) should land on the
 * other. The squared miss splits into the part of the pair difference d that
 * lies off the normal, plus four times the pair midpoint's distance from the
 * plane. Summed over the pairs that is a constant minus nᵀ(D − 4M)n, where D
 * is the weighted second moment of the differences and M the weighted scatter
 * of the midpoints. So the best normal is the top eigenvector of D − 4M, and
 * the plane passes through the mean midpoint. Shifting by 4·tr(M) keeps the
 * matrix positive so plain power iteration finds that eigenvector.
 *
 * The normal is oriented from the subject's right toward their left.
 */
function fitMirrorPlane(pairs) {
  let weightSum = 0;
  const center = { x: 0, y: 0, z: 0 };
  const guess = { x: 0, y: 0, z: 0 };
  for (const [right, left, weight] of pairs) {
    center.x += ((right.x + left.x) / 2) * weight;
    center.y += ((right.y + left.y) / 2) * weight;
    center.z += ((right.z + left.z) / 2) * weight;
    guess.x += (left.x - right.x) * weight;
    guess.y += (left.y - right.y) * weight;
    guess.z += (left.z - right.z) * weight;
    weightSum += weight;
  }
  if (!weightSum) return null;
  center.x /= weightSum;
  center.y /= weightSum;
  center.z /= weightSum;

  const m = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  let scatter = 0;
  for (const [right, left, weight] of pairs) {
    const d = [left.x - right.x, left.y - right.y, left.z - right.z];
    const c = [
      (right.x + left.x) / 2 - center.x,
      (right.y + left.y) / 2 - center.y,
      (right.z + left.z) / 2 - center.z,
    ];
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) m[i][j] += weight * (d[i] * d[j] - 4 * c[i] * c[j]);
    }
    scatter += weight * (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]);
  }
  for (let i = 0; i < 3; i += 1) m[i][i] += 4 * scatter;

  const start = unit3(guess) || { x: 1, y: 0, z: 0 };
  const normal = dominantAxis(m, start);
  return { normal: dot3(normal, guess) < 0 ? scale3(normal, -1) : normal, center };
}

/** Distance between each pair's reflected right point and its left point. */
function mirrorMisses(pairs, plane) {
  const { normal: n, center: c } = plane;
  return pairs.map((pair) => {
    const [right, left] = pair;
    const offset = 2 * ((right.x - c.x) * n.x + (right.y - c.y) * n.y + (right.z - c.z) * n.z);
    const miss = Math.hypot(right.x - offset * n.x - left.x, right.y - offset * n.y - left.y, right.z - offset * n.z - left.z);
    return { pair, miss };
  });
}

/**
 * Robust mirror fit. The worst 15% of pairs (hair over a brow, a hand, one bad
 * landmark) are dropped and the plane is refit on the rest, twice, so an
 * outlier can neither tilt the plane nor dominate the error. Returns the plane
 * and the weighted mean miss of the trusted pairs, in input units.
 */
function robustMirror(pairs) {
  let plane = fitMirrorPlane(pairs);
  if (!plane) return null;
  const keep = Math.max(4, Math.floor(pairs.length * 0.85));
  const trusted = () =>
    mirrorMisses(pairs, plane)
      .sort((a, b) => a.miss - b.miss)
      .slice(0, keep);
  for (let round = 0; round < 2; round += 1) {
    plane = fitMirrorPlane(trusted().map((entry) => entry.pair)) || plane;
  }
  let miss = 0;
  let weightSum = 0;
  for (const entry of trusted()) {
    miss += entry.miss * entry.pair[2];
    weightSum += entry.pair[2];
  }
  return { ...plane, miss: weightSum ? miss / weightSum : 0 };
}

/**
 * The face's own coordinate frame, in pixels.
 *
 *   x: the mirror-plane normal, the subject's right → left axis.
 *   z: where the face points. It is the least-spread axis of the whole mesh
 *      perpendicular to x (a face is wide and tall but shallow), oriented
 *      away from the camera like MediaPipe's z.
 *   y: completes the right-handed frame, from brow toward chin.
 *
 * Reading points in (x, y) is a canonical frontal view: the face as seen
 * straight down the lens, whatever the head's yaw, pitch or roll. The whole
 * mesh fixes "straight on", not one landmark, so a receding or jutting chin
 * stays visible in the grade instead of being rotated away. Pitch here is
 * positive when the chin drops toward the chest.
 */
function faceFrame(points, xAxis) {
  const count = points.length;
  const origin = { x: 0, y: 0, z: 0 };
  for (const p of points) {
    origin.x += p.x / count;
    origin.y += p.y / count;
    origin.z += p.z / count;
  }
  // Orthonormal basis (u, v) of the plane perpendicular to x.
  const helper = Math.abs(xAxis.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
  const u = unit3(sub3(helper, scale3(xAxis, dot3(helper, xAxis))));
  const v = cross3(xAxis, u);
  let suu = 0;
  let svv = 0;
  let suv = 0;
  for (const p of points) {
    const d = sub3(p, origin);
    const a = dot3(d, u);
    const b = dot3(d, v);
    suu += a * a;
    svv += b * b;
    suv += a * b;
  }
  // The 2×2 scatter's major axis sits at theta from u (face height); depth is the minor axis.
  const theta = 0.5 * Math.atan2(2 * suv, suu - svv);
  let z = unit3({
    x: -Math.sin(theta) * u.x + Math.cos(theta) * v.x,
    y: -Math.sin(theta) * u.y + Math.cos(theta) * v.y,
    z: -Math.sin(theta) * u.z + Math.cos(theta) * v.z,
  });
  if (z.z < 0) z = scale3(z, -1);
  const y = cross3(z, xAxis);
  return {
    origin,
    x: xAxis,
    y,
    z,
    yaw: toDeg(Math.atan2(z.x, z.z)),
    pitch: toDeg(Math.atan2(-z.y, z.z)),
    roll: toDeg(Math.atan2(xAxis.y, xAxis.x)),
  };
}

/** Express pixel points in a face frame: x right, y down, z into the head. */
function toFaceFrame(points, frame) {
  const { origin, x, y, z } = frame;
  return points.map((p) => {
    const d = sub3(p, origin);
    return { x: dot3(d, x), y: dot3(d, y), z: dot3(d, z) };
  });
}

/** Composite weights: how much each subgrade counts toward the raw score. */
export const METRIC_WEIGHTS = { symmetry: 0.26, jaw: 0.3, eyes: 0.22, harmony: 0.22 };

/**
 * Ideal chin drop (chin below the jaw-corner line, over face height),
 * calibrated to real MediaPipe meshes read square to the lens. See the
 * jawline section of scoreFace.
 */
export const CHIN_DROP_IDEAL = 0.21;

const METRIC_KEYS = ["symmetry", "jaw", "eyes", "harmony"];

/** Weighted sum of the four 0–100 subgrades. */
function compositeRaw(metrics) {
  return clamp(
    metrics.symmetry * METRIC_WEIGHTS.symmetry +
      metrics.jaw * METRIC_WEIGHTS.jaw +
      metrics.eyes * METRIC_WEIGHTS.eyes +
      metrics.harmony * METRIC_WEIGHTS.harmony,
    0,
    100,
  );
}

/**
 * Score one face.
 * @param {Array<{x:number,y:number,z?:number}>} landmarks 478 normalized landmarks
 * @param {{width:number,height:number}} frame
 */
export function scoreFace(landmarks, frame) {
  if (!Array.isArray(landmarks) || landmarks.length < 455) {
    throw new Error("scoreFace needs a 478-point face landmark set");
  }
  const { width, height } = frame;
  const image = toPoints(landmarks, width, height);

  // --- Pose -------------------------------------------------------------
  // The mirror plane gives the face's left/right axis; the mesh gives the
  // direction it points. Every metric below reads the face in that frame,
  // so a turned or tilted head is graded as if it were square to the lens.
  const mirror = robustMirror(SYMMETRY_PAIRS.map(([ri, li, weight]) => [image[ri], image[li], weight]));
  const pose = faceFrame(image, mirror ? mirror.normal : { x: 1, y: 0, z: 0 });
  const p = toFaceFrame(image, pose);
  const at = (i) => p[i];

  const fw = Math.max(1, dist(at(LM.rightCheek), at(LM.leftCheek)));
  const fh = Math.max(1, dist(at(LM.forehead), at(LM.chin)));
  const eyeMid = mid(at(LM.rightEyeInner), at(LM.leftEyeInner));
  const mouthMid = mid(at(LM.rightMouth), at(LM.leftMouth));

  // --- Symmetry ---------------------------------------------------------
  // The mirror plane is fit in 3D, so a turned head does not read as a
  // lopsided face; only local left/right disagreement counts. The worst
  // pairs are trimmed and the plane refit, so hair or one bad landmark can
  // neither tilt the plane nor dominate the grade. Rotation does not change
  // the miss, and the face width it is divided by is read in the face frame
  // (the image width shrinks as the head turns), so turning away no longer
  // costs symmetry points.
  const bilateralError = mirror ? mirror.miss / fw : 0;
  const symmetry = clamp(100 * Math.exp(-0.5 * (bilateralError / 0.04) ** 2), 0, 100);

  // --- Jawline ----------------------------------------------------------
  const jawWidth = dist(at(LM.rightJaw), at(LM.leftJaw));
  const jawRatio = jawWidth / fw;
  const gonialRight = angleAt(at(LM.rightCheek), at(LM.rightJaw), at(LM.chin));
  const gonialLeft = angleAt(at(LM.leftCheek), at(LM.leftJaw), at(LM.chin));
  const gonial = (gonialRight + gonialLeft) / 2;
  // Chin drop: how far the chin sits below the jaw-corner line, as a share
  // of face height. MediaPipe's jaw-corner landmarks (172/397) sit near the
  // gonion, well above the chin, so real faces read about 0.20–0.22 square to
  // the lens (both bundled demo faces: 0.199 and 0.215). The old ideal of
  // 0.135 put nearly every real face 1.5–2σ out and made SOFT JAW the leak
  // almost by default. Further below the ideal is a flatter jaw line;
  // further above is a long or steep chin.
  const chinDrop = distanceToLine(at(LM.chin), at(LM.rightJaw), at(LM.leftJaw)) / fh;

  const jawScore =
    closeness(jawRatio, 0.79, 0.11) * 0.45 +
    closeness(gonial, 127, 18) * 0.3 +
    closeness(chinDrop, CHIN_DROP_IDEAL, 0.05) * 0.25;

  // --- Eye area ---------------------------------------------------------
  // The face frame already removes roll, so a relaxed head tilt cannot read
  // as canthal tilt. Vertical placements are still taken along the face's
  // own forehead → chin axis (its calibration reference), which in the frame
  // is vertical up to the face's own asymmetry.
  const axisLen = Math.max(1, Math.hypot(at(LM.chin).x - at(LM.forehead).x, at(LM.chin).y - at(LM.forehead).y));
  const axis = {
    x: (at(LM.chin).x - at(LM.forehead).x) / axisLen,
    y: (at(LM.chin).y - at(LM.forehead).y) / axisLen,
  };
  const axial = (point) =>
    (point.x - at(LM.forehead).x) * axis.x + (point.y - at(LM.forehead).y) * axis.y;

  const tiltRight =
    Math.atan2(at(LM.rightEyeInner).y - at(LM.rightEyeOuter).y, Math.abs(at(LM.rightEyeOuter).x - at(LM.rightEyeInner).x)) *
    (180 / Math.PI);
  const tiltLeft =
    Math.atan2(at(LM.leftEyeInner).y - at(LM.leftEyeOuter).y, Math.abs(at(LM.leftEyeOuter).x - at(LM.leftEyeInner).x)) *
    (180 / Math.PI);
  // Positive means the outer corner sits higher than the inner corner.
  const canthalTilt = (tiltRight + tiltLeft) / 2;
  const earRight = dist(at(LM.rightEyeUpper), at(LM.rightEyeLower)) / Math.max(1, dist(at(LM.rightEyeOuter), at(LM.rightEyeInner)));
  const earLeft = dist(at(LM.leftEyeUpper), at(LM.leftEyeLower)) / Math.max(1, dist(at(LM.leftEyeOuter), at(LM.leftEyeInner)));
  const eyeAspect = (earRight + earLeft) / 2;
  const eyeSpacing = dist(at(LM.rightIris), at(LM.leftIris)) / fw;

  const eyes =
    closeness(canthalTilt, 5.5, 5.2) * 0.42 +
    closeness(eyeAspect, 0.31, 0.085) * 0.33 +
    closeness(eyeSpacing, 0.43, 0.055) * 0.25;

  // --- Golden-ratio harmony --------------------------------------------
  // Read in the face frame, so foreshortening from a turned or tipped head
  // cannot stretch the face toward (or away from) the ideal ratio.
  const faceRatio = fh / fw;
  const eyeLine = axial(eyeMid) / fh;
  const noseAxial = axial(at(LM.noseBottom));
  const lowerThird = (fh - noseAxial) / fh;
  const midface = (noseAxial - axial(eyeMid)) / fh;
  const mouthPos = (axial(mouthMid) - noseAxial) / Math.max(1, fh - noseAxial);
  const noseWidth = dist(at(LM.noseRight), at(LM.noseLeft)) / fw;

  const harmony =
    closeness(faceRatio, 1.36, 0.18) * 0.28 +
    closeness(eyeLine, 0.35, 0.08) * 0.18 +
    closeness(lowerThird, 0.37, 0.06) * 0.18 +
    closeness(midface, 0.3, 0.05) * 0.14 +
    closeness(mouthPos, 0.35, 0.08) * 0.12 +
    closeness(noseWidth, 0.27, 0.05) * 0.1;

  // --- Composite --------------------------------------------------------
  const metrics = { symmetry, jaw: jawScore, eyes, harmony };
  const raw = compositeRaw(metrics);
  const psl = pslFromRaw(raw);
  const dominant = dominantMetric(metrics);
  const flaw = flawMetric(metrics);

  return {
    symmetry: round1(symmetry),
    jaw: round1(jawScore),
    eyes: round1(eyes),
    harmony: round1(harmony),
    // Each subgrade on the PSL scale itself, so the four displayed values
    // average (by METRIC_WEIGHTS) to approximately the headline PSL.
    subPsl: {
      symmetry: round1(pslFromRaw(symmetry)),
      jaw: round1(pslFromRaw(jawScore)),
      eyes: round1(pslFromRaw(eyes)),
      harmony: round1(pslFromRaw(harmony)),
    },
    raw: round1(raw),
    psl: round1(psl),
    dominant,
    flaw,
    details: {
      symmetryError: round4(bilateralError),
      faceRatio: round3(faceRatio),
      jawRatio: round3(jawRatio),
      gonial: round1(gonial),
      chinDrop: round3(chinDrop),
      canthalTilt: round1(canthalTilt),
      eyeAspect: round3(eyeAspect),
      eyeSpacing: round3(eyeSpacing),
      eyeLine: round3(eyeLine),
      lowerThird: round3(lowerThird),
      midface: round3(midface),
      mouthPos: round3(mouthPos),
      mouthOpen: round3(
        dist(at(LM.upperLip), at(LM.lowerLip)) / Math.max(1, dist(at(LM.rightMouth), at(LM.leftMouth))),
      ),
      noseWidth: round3(noseWidth),
      // Head pose in degrees, camera-relative. Yaw and pitch do not enter the
      // grade; the engine uses them to gate and weight frames.
      yaw: round1(pose.yaw),
      pitch: round1(pose.pitch),
      roll: round1(pose.roll),
    },
  };
}

/**
 * Map the 0–100 raw composite to the 1–10 PSL-style scale.
 *
 * Anchored to what real MediaPipe faces score. Every subgrade is a soft
 * closeness to an ideal, so real scans bunch up between raw 75 and 95, and
 * a harsh scale has to stretch that band across the grades: an ordinary
 * face (raw 85) reads 5.5, a weak one (raw 80) 4.5, raw 75 is 3.7, the
 * synthetic demo faces (raw 90.8 and 95.0) read 6.9 and 8.0, and a 9 still
 * takes a near-flawless 98. Each raw point is worth more PSL the higher it
 * goes, so the top stays rare. Linear interpolation keeps the curve
 * transparent and monotonic.
 *
 * History: version 1 treated raw 60 as a median face and put nearly
 * everyone in the high 7s and 8s; version 2 never graded a real scan below
 * 5.5.
 */
const PSL_ANCHORS = [
  [0, 1],
  [50, 1.8],
  [70, 2.9],
  [80, 4.5],
  [85, 5.5],
  [90, 6.7],
  [95, 8.0],
  [98, 9.0],
  [100, 10],
];

/**
 * Version of PSL_ANCHORS. Saved results carry the version they were graded
 * on; the app regrades older ones from their stored raw composite. Bump it
 * whenever the anchors change.
 */
export const PSL_CURVE_VERSION = 3;

export function pslFromRaw(raw) {
  const value = clamp(Number.isFinite(raw) ? raw : 0, 0, 100);
  for (let i = 1; i < PSL_ANCHORS.length; i += 1) {
    const [x1, y1] = PSL_ANCHORS[i - 1];
    const [x2, y2] = PSL_ANCHORS[i];
    if (value <= x2) {
      const t = (value - x1) / (x2 - x1);
      return clamp(y1 + (y2 - y1) * t, 1, 10);
    }
  }
  return 10;
}

export const METRIC_META = {
  symmetry: {
    label: "SYM",
    full: "Symmetry",
    ideal: "MIRROR",
    flaw: "LOPSIDED",
    note: "left/right agreement across the midline",
  },
  jaw: {
    label: "JAW",
    full: "Jawline",
    ideal: "CHISEL",
    flaw: "SOFT JAW",
    note: "jaw width, gonial angle, chin drop",
  },
  eyes: {
    label: "EYE",
    full: "Eye area",
    ideal: "HUNTER EYES",
    flaw: "TIRED EYES",
    note: "canthal tilt, aperture, spacing",
  },
  harmony: {
    label: "HAR",
    full: "Harmony",
    ideal: "GOLDEN",
    flaw: "OFF-GRID",
    note: "thirds, ratios, nose and mouth placement",
  },
};

function dominantMetric(metrics) {
  let best = "symmetry";
  for (const key of ["symmetry", "jaw", "eyes", "harmony"]) {
    if (metrics[key] > metrics[best]) best = key;
  }
  return { key: best, label: METRIC_META[best].ideal };
}

function flawMetric(metrics) {
  let worst = "symmetry";
  for (const key of ["symmetry", "jaw", "eyes", "harmony"]) {
    if (metrics[key] < metrics[worst]) worst = key;
  }
  return { key: worst, label: METRIC_META[worst].flaw };
}

/**
 * Has a running weight reached half the total? Exact ties (cumulative weight
 * landing on exactly half) must resolve the same way however the sum was
 * accumulated, so float dust below 1e-9 of the total counts as reached.
 */
const reachesHalf = (cumulative, total) => cumulative >= total / 2 - total * 1e-9;

/**
 * Weighted median: the value where cumulative weight crosses half the total.
 * Falls back to the plain median when weights are absent or degenerate.
 */
function weightedMedian(values, weights) {
  const pairs = values
    .map((value, i) => ({ value, weight: Number.isFinite(weights?.[i]) && weights[i] > 0 ? weights[i] : 1 }))
    .filter((p) => Number.isFinite(p.value))
    .sort((a, b) => a.value - b.value);
  if (!pairs.length) return null;
  const total = pairs.reduce((sum, p) => sum + p.weight, 0);
  if (!total) return median(values);
  let cumulative = 0;
  for (const p of pairs) {
    cumulative += p.weight;
    if (reachesHalf(cumulative, total)) return p.value;
  }
  return pairs[pairs.length - 1].value;
}

const sampleWeightOf = (sample) => (Number.isFinite(sample?.weight) && sample.weight > 0 ? sample.weight : 1);

/**
 * A scan's score from its per-frame samples: the weighted median of each
 * subgrade, recombined into the composite. This is the one definition shared
 * by the final grade, the live readout during the scan, and the duel
 * bootstrap, so the number on screen mid-scan is the number that lands.
 */
export function compositeOf(samples) {
  if (!samples?.length) return null;
  const weights = samples.map(sampleWeightOf);
  const out = {};
  for (const key of METRIC_KEYS) {
    out[key] = weightedMedian(
      samples.map((s) => s?.[key]),
      weights,
    );
    if (out[key] == null) return null;
  }
  out.raw = compositeRaw(out);
  out.psl = pslFromRaw(out.raw);
  return out;
}

/**
 * Median of a list of per-frame score objects, recomputing the composite.
 * Samples may carry a `weight` (the engine sets it from face size in frame
 * and how square the head is to the lens: landmarks are more accurate when
 * the face fills more pixels and faces the camera). Unweighted samples
 * behave exactly like the plain per-metric median.
 */
export function medianScores(samples) {
  const out = compositeOf(samples);
  if (!out) return null;
  out.subPsl = {
    symmetry: round1(pslFromRaw(out.symmetry)),
    jaw: round1(pslFromRaw(out.jaw)),
    eyes: round1(pslFromRaw(out.eyes)),
    harmony: round1(pslFromRaw(out.harmony)),
  };
  out.dominant = dominantMetric(out);
  out.flaw = flawMetric(out);
  out.details = {};
  const detailKeys = Object.keys(samples[0].details || {});
  for (const key of detailKeys) out.details[key] = median(samples.map((s) => s.details?.[key]));
  out.stability = stabilityOf(samples);
  out.sampleCount = samples.length;
  return out;
}

/** 0–100 consistency score from the spread of the per-frame composites. */
export function stabilityOf(samples) {
  const psls = samples.map((s) => s.psl);
  const sd = stddev(psls);
  if (sd == null) return 0;
  return clamp(100 - sd * 46, 0, 100);
}

/* ------------------------------------------------------------------ */
/* Duel verdict                                                        */
/* ------------------------------------------------------------------ */

/** Displayed margins of 0.1 PSL or less are a draw. */
export const DRAW_BAND = 0.15;

/** A lead that holds in fewer resamples than this is inside scan noise. */
export const MIN_CALL_CONFIDENCE = 0.7;

/**
 * compositeOf() for resamples of one fixed sample list. A resample is a count
 * per sample (how many times it was drawn); each metric's order is sorted
 * once, so every resample's weighted medians are a single O(n) walk. Returns
 * the same PSL compositeOf() would for the expanded list, or null if empty.
 */
function compositeResampler(samples) {
  const weights = samples.map(sampleWeightOf);
  const orders = METRIC_KEYS.map((key) =>
    samples
      .map((_, index) => index)
      .filter((index) => Number.isFinite(samples[index]?.[key]))
      .sort((p, q) => samples[p][key] - samples[q][key]),
  );
  return (counts) => {
    const metrics = {};
    for (let k = 0; k < METRIC_KEYS.length; k += 1) {
      const key = METRIC_KEYS[k];
      let total = 0;
      for (const index of orders[k]) total += counts[index] * weights[index];
      if (!total) return null;
      let cumulative = 0;
      for (const index of orders[k]) {
        cumulative += counts[index] * weights[index];
        if (reachesHalf(cumulative, total)) {
          metrics[key] = samples[index][key];
          break;
        }
      }
    }
    return pslFromRaw(compositeRaw(metrics));
  };
}

/**
 * Paired, circular block bootstrap of the PSL gap between two scans.
 *
 * Re-running the scan from the same footage: whole runs of consecutive frames
 * are resampled (the tracker smooths landmarks, so neighbouring frames are
 * not independent), and both faces are always drawn from the same frames so
 * the light and motion they shared stays paired. Samples carry the engine's
 * `frame` index; samples without one are paired by order.
 */
function bootstrapGap(samplesA, samplesB, { iterations, block, seed, lead }) {
  const byFrame = new Map();
  const add = (list, side) =>
    list.forEach((sample, index) => {
      const key = Number.isFinite(sample?.frame) ? sample.frame : index;
      if (!byFrame.has(key)) byFrame.set(key, { a: -1, b: -1 });
      byFrame.get(key)[side] = index;
    });
  add(samplesA, "a");
  add(samplesB, "b");
  const frames = [...byFrame.keys()].sort((p, q) => p - q).map((key) => byFrame.get(key));
  const count = frames.length;
  const span = Math.max(1, Math.min(Math.round(block), count));
  const random = mulberry32(seed);
  const resampleA = compositeResampler(samplesA);
  const resampleB = compositeResampler(samplesB);
  const countsA = new Float64Array(samplesA.length);
  const countsB = new Float64Array(samplesB.length);

  const gaps = [];
  let agree = 0;
  for (let i = 0; i < iterations; i += 1) {
    countsA.fill(0);
    countsB.fill(0);
    for (let filled = 0; filled < count; filled += span) {
      const start = Math.floor(random() * count);
      for (let k = 0; k < span && filled + k < count; k += 1) {
        const frame = frames[(start + k) % count];
        if (frame.a >= 0) countsA[frame.a] += 1;
        if (frame.b >= 0) countsB[frame.b] += 1;
      }
    }
    const pslA = resampleA(countsA);
    const pslB = resampleB(countsB);
    if (pslA == null || pslB == null) continue;
    const gap = pslA - pslB;
    gaps.push(gap);
    if (gap === 0) agree += 0.5;
    else if (Math.sign(gap) === lead) agree += 1;
  }
  if (!gaps.length) return { confidence: 0.5, interval: null };
  gaps.sort((p, q) => p - q);
  const at = (f) => gaps[Math.round(f * (gaps.length - 1))];
  return {
    confidence: lead ? agree / gaps.length : 0.5,
    interval: [round2(at(0.1)), round2(at(0.9))],
  };
}

/**
 * Judge a duel from the two scans' per-frame samples.
 *
 * Grades are compared to one decimal, exactly as displayed, and a gap inside
 * DRAW_BAND is a draw (`call: "even"`). A wider gap must also survive the
 * bootstrap: if the leader stays ahead in fewer than `minConfidence` of the
 * resampled scans, the gap is scan noise and the duel is a draw
 * (`call: "noise"`). Anything else is a mog (`call: "mog"`).
 *
 * The bootstrap only sees noise inside this scan. Light, pose and expression
 * that are steady for the whole scan are not in it, so `confidence` is an
 * upper bound on how repeatable the result is, and a low one is a real
 * warning.
 *
 * @returns {null | {winner:"a"|"b"|"draw", call:"mog"|"even"|"noise",
 *   leader:"a"|"b"|null, diff:number, margin:number, confidence:number,
 *   interval:[number, number]|null, pslA:number, pslB:number}}
 *   `diff` is A − B in displayed PSL; `interval` is the 80% bootstrap
 *   interval of the unrounded A − B gap.
 */
export function judgeDuel(samplesA, samplesB, options = {}) {
  const {
    drawBand = DRAW_BAND,
    minConfidence = MIN_CALL_CONFIDENCE,
    iterations = 400,
    block = 5,
    seed = 0x6d6f67,
  } = options;
  const a = compositeOf(samplesA);
  const b = compositeOf(samplesB);
  if (!a || !b) return null;

  const pslA = round1(a.psl);
  const pslB = round1(b.psl);
  const diff = round1(pslA - pslB);
  const margin = Math.abs(diff);
  const lead = a.psl === b.psl ? 0 : a.psl > b.psl ? 1 : -1;
  const { confidence, interval } = bootstrapGap(samplesA, samplesB, { iterations, block, seed, lead });

  let call = "mog";
  if (margin <= drawBand) call = "even";
  else if (confidence < minConfidence) call = "noise";

  return {
    winner: call === "mog" ? (diff > 0 ? "a" : "b") : "draw",
    call,
    leader: lead > 0 ? "a" : lead < 0 ? "b" : null,
    diff,
    margin,
    confidence: Math.round(confidence * 1000) / 1000,
    interval,
    pslA,
    pslB,
  };
}

/* ------------------------------------------------------------------ */
/* Ranks and Elo                                                       */
/* ------------------------------------------------------------------ */

/** Tier bands observed in the Omoggle client bundle. */
export const TIERS = [
  { name: "Molecule", short: "MOL", min: -Infinity, max: -1, color: "#b8c4bd", note: "below calibration" },
  { name: "Sub3", short: "SUB3", min: 0, max: 500, color: "#b98a54", note: "sub-3 calibration" },
  { name: "LTN", short: "LTN", min: 501, max: 1000, color: "#8fc7a8", note: "low-tier normie" },
  { name: "MTN", short: "MTN", min: 1001, max: 2500, color: "#b9e36b", note: "mid-tier normie" },
  { name: "HTN", short: "HTN", min: 2501, max: 5000, color: "#e6dc72", note: "high-tier normie" },
  { name: "Chadlite", short: "CHADLITE", min: 5001, max: 19999, color: "#f0b24a", note: "top 20%" },
  { name: "Chad", short: "CHAD", min: 20000, max: Infinity, color: "#ff6b45", note: "top tier" },
  { name: "Slayer", short: "SLAYER", min: 20001, max: Infinity, color: "#ff4d7d", positional: true, note: "top 100 ladder" },
  { name: "Adam", short: "ADAM", min: 20001, max: Infinity, color: "#ff3b30", positional: true, note: "top 20 ladder" },
];

export const START_ELO = 1000;

/**
 * Resolve a tier from Elo. Positional tiers only apply when a rank and a
 * ladder size are supplied.
 */
export function tierForElo(elo, { rank = null, total = null } = {}) {
  const value = Number.isFinite(elo) ? Math.round(elo) : 0;
  if (value < 0) return TIERS[0];
  let base = TIERS[2];
  for (let i = TIERS.length - 1; i >= 0; i--) {
    const tier = TIERS[i];
    if (!tier.positional && value >= tier.min) {
      base = tier;
      break;
    }
  }
  if (base.name === "Chad" && rank && total) {
    if (total >= 100 && rank <= 20) return TIERS.find((t) => t.name === "Adam");
    if (total >= 100 && rank <= 100) return TIERS.find((t) => t.name === "Slayer");
    if (total >= 20 && rank <= 20 && total < 100) return TIERS.find((t) => t.name === "Adam");
  }
  return base;
}

export function tierByName(name) {
  return TIERS.find((t) => t.name.toLowerCase() === String(name).toLowerCase()) || TIERS[0];
}

/** Standard Elo with a bounded margin multiplier. Zero-sum. */
export function eloDelta(ratingA, ratingB, scoreA, { k = 24, margin = 0 } = {}) {
  const expectedA = 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
  const marginMultiplier = 1 + clamp(margin * 0.12, 0, 0.6);
  const kEff = k * marginMultiplier;
  const deltaA = Math.round(kEff * (scoreA - expectedA));
  return { deltaA, deltaB: -deltaA, expectedA, kEff };
}

/** Rank a profile within a local ladder. */
export function rankProfiles(profiles) {
  return [...profiles]
    .sort((a, b) => b.elo - a.elo || b.wins - a.wins || a.name.localeCompare(b.name))
    .map((profile, index) => ({ ...profile, rank: index + 1 }));
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function round1(n) {
  return Math.round(n * 10) / 10;
}
function round2(n) {
  return Math.round(n * 100) / 100;
}
function round3(n) {
  return Math.round(n * 1000) / 1000;
}
function round4(n) {
  return Math.round(n * 10000) / 10000;
}

export const __internals = {
  median,
  mean,
  stddev,
  angleAt,
  distanceToLine,
  closeness,
  clamp,
  dist,
  compositeResampler,
};
