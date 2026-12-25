/**
 * OMOGGLE — face engine.
 *
 * Owns the camera (or the demo image), the MediaPipe Face Landmarker, the
 * tracking overlay, and the multi-frame scan. Everything is local: no frame,
 * landmark, or score ever leaves this page.
 */

import { FaceLandmarker, FilesetResolver } from "../vendor/mediapipe/vision_bundle.mjs";
import { scoreFace, medianScores, compositeOf, stabilityOf } from "./scoring.js";

const WASM_DIR = new URL("../vendor/mediapipe/wasm", import.meta.url).href;
const MODEL_URL = new URL("../models/face_landmarker.task", import.meta.url).href;

const DISPLAY_W = 1280;
const DISPLAY_H = 720;
const DETECT_INTERVAL = 1000 / 30;
const MESH_ALPHA = 0.5;

const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378,
  400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54,
  103, 67, 109,
];

const LIPS_OUTER = [
  61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84,
  181, 91, 146,
];

const RIGHT_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const LEFT_EYE = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];

const RIGHT_BROW = [46, 53, 52, 65, 55, 70, 63, 105, 66, 107];
const LEFT_BROW = [276, 283, 282, 295, 285, 300, 293, 334, 296, 336];

const NOSE = [168, 6, 197, 195, 5, 4, 1, 2];
const JAWLINE = [234, 132, 58, 172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397, 288, 361, 454];

const KEY_DOTS = [
  33, 133, 159, 145, 362, 263, 386, 374, 468, 473, 61, 291, 13, 14, 10, 152, 168,
  2, 234, 454, 172, 397,
];

const PALETTE = {
  a: "#c8ff3d",
  b: "#ff5a3c",
  bone: "#f4efe3",
  ink: "#0b0f0d",
  red: "#ff3b30",
  grid: "rgba(244,239,227,0.10)",
  gridStrong: "rgba(200,255,61,0.22)",
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Eyes-closed frames grade the eye metric on lids, not eyes. Skip them. */
function isBlink(score) {
  return (score?.details?.eyeAspect ?? 1) <= 0.07;
}

/** Talking/yawning frames move the chin landmark; they are not the resting face. */
function isExpressive(score) {
  return (score?.details?.mouthOpen ?? 0) > 0.38;
}

function sampleUsable(score) {
  return !!score && !isBlink(score) && !isExpressive(score);
}

/**
 * Head-pose limits, in degrees, for a frame to count. Grades are measured in
 * the face's own frame, so angle no longer moves a score directly; these
 * limits exist because MediaPipe's far-cheek and jaw landmarks are guessed
 * rather than seen as the head turns away. Natural portraits read about
 * +3° to +5° of pitch (chin slightly down).
 */
const POSE_LIMITS = { yaw: 25, pitch: 20 };

/** Which way, if any, a face is too far off the lens. */
function poseCheck(score) {
  const yaw = score?.details?.yaw;
  const pitch = score?.details?.pitch;
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return { ok: false, issue: "turned" };
  if (Math.abs(yaw) > POSE_LIMITS.yaw) return { ok: false, issue: "turned" };
  if (pitch > POSE_LIMITS.pitch) return { ok: false, issue: "chin-down" };
  if (pitch < -POSE_LIMITS.pitch) return { ok: false, issue: "chin-up" };
  return { ok: true, issue: null };
}

/**
 * Landmarks are more accurate when the face fills more of the frame and
 * when it squares up to the lens, so those frames count for more.
 */
function sampleWeight(face) {
  const size = clamp((face.displayBox?.h || 200) / 260, 0.45, 1.6);
  const yaw = (face.score?.details?.yaw || 0) / POSE_LIMITS.yaw;
  const pitch = (face.score?.details?.pitch || 0) / POSE_LIMITS.pitch;
  const pose = clamp(1 - 0.5 * (yaw * yaw + pitch * pitch), 0.4, 1);
  return size * pose;
}

/** Live readout: the same composite the final grade will use. */
function livePsl(samples) {
  return compositeOf(samples)?.psl ?? null;
}

export class FaceEngine {
  constructor({ canvas, video, onFaces, onStatus, onError } = {}) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext("2d");
    this.video = video;
    this.onFaces = onFaces || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onError = onError || (() => {});

    this.canvas.width = DISPLAY_W;
    this.canvas.height = DISPLAY_H;

    this.landmarker = null;
    this.stream = null;
    this.source = null;
    this.sourceKind = "none";
    this.demoImage = null;
    this.demoCanvas = null;
    this.demoStart = 0;
    this.running = false;
    this.raf = 0;
    this.lastDetect = 0;
    this.lastTimestamp = 0;
    this.lastFaces = [];
    this.lastRawFaces = [];
    this.lastFaceAt = 0;
    this.mirror = true;
    this.grid = true;
    this.labels = { a: "PLAYER A", b: "PLAYER B" };
    this.scanSession = null;
    this.scanSessionPhase = 0;
    this.scanSessionStart = 0;
    this.frameCount = 0;
    this.lastFaceEmit = 0;
    this.destroyed = false;
    this.initPromise = null;
    this.modelDelegate = "GPU";
  }

  /* ---------------------------------------------------------------- */
  /* Lifecycle                                                        */
  /* ---------------------------------------------------------------- */

  async init(onProgress = () => {}) {
    if (this.landmarker) return this.landmarker;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      onProgress({ phase: "fileset", message: "LOADING VISION RUNTIME" });
      const fileset = await FilesetResolver.forVisionTasks(WASM_DIR);
      onProgress({ phase: "model", message: "LOADING FACE MODEL" });
      const options = {
        baseOptions: {
          modelAssetPath: MODEL_URL,
          delegate: this.modelDelegate,
        },
        runningMode: "VIDEO",
        numFaces: 2,
        minFaceDetectionConfidence: 0.45,
        minFacePresenceConfidence: 0.45,
        minTrackingConfidence: 0.45,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false,
      };
      try {
        this.landmarker = await FaceLandmarker.createFromOptions(fileset, options);
      } catch (err) {
        if (this.modelDelegate !== "GPU") throw err;
        onProgress({ phase: "model", message: "GPU UNAVAILABLE · FALLING BACK TO CPU" });
        this.modelDelegate = "CPU";
        options.baseOptions.delegate = "CPU";
        this.landmarker = await FaceLandmarker.createFromOptions(fileset, options);
      }
      onProgress({ phase: "ready", message: "VISION READY" });
      return this.landmarker;
    })();
    return this.initPromise;
  }

  async startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser does not expose a camera API. Use Chrome, Edge, or Safari on localhost.");
    }
    this.stopStream();
    this.sourceKind = "camera";
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: "user",
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
    if (!this.video.videoWidth) {
      await new Promise((resolve) => {
        const done = () => {
          this.video.removeEventListener("loadedmetadata", done);
          resolve();
        };
        this.video.addEventListener("loadedmetadata", done);
      });
    }
    this.source = this.video;
    this.startLoop();
    return { width: this.video.videoWidth, height: this.video.videoHeight };
  }

  async startDemo(url = new URL("../assets/demo/demo-duo.jpg", import.meta.url).href) {
    this.stopStream();
    this.sourceKind = "demo";
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    this.demoImage = img;
    this.demoCanvas = document.createElement("canvas");
    this.demoCanvas.width = DISPLAY_W;
    this.demoCanvas.height = DISPLAY_H;
    this.demoStart = performance.now();
    this.source = this.demoCanvas;
    this.startLoop();
    return { width: DISPLAY_W, height: DISPLAY_H };
  }

  stopStream() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.video) {
      this.video.pause?.();
      this.video.srcObject = null;
    }
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.stopStream();
    this.source = null;
    this.sourceKind = "none";
    this.lastFaces = [];
    this.lastRawFaces = [];
    this.emitFaces(true);
  }

  destroy() {
    this.destroyed = true;
    this.stop();
    this.landmarker?.close?.();
    this.landmarker = null;
  }

  setMirror(value) {
    this.mirror = !!value;
  }

  setGrid(value) {
    this.grid = !!value;
  }

  setLabels(labels) {
    this.labels = { ...this.labels, ...labels };
  }

  /* ---------------------------------------------------------------- */
  /* Loop                                                             */
  /* ---------------------------------------------------------------- */

  startLoop() {
    if (this.running) return;
    this.running = true;
    const tick = () => {
      if (!this.running || this.destroyed) return;
      const now = performance.now();
      this.frameCount += 1;
      if (this.sourceKind === "demo") this.drawDemoSource(now);
      this.renderBase();
      if (this.landmarker && this.source && now - this.lastDetect >= DETECT_INTERVAL) {
        this.lastDetect = now;
        this.detect(now);
      }
      this.renderOverlay(now);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  drawDemoSource(now) {
    if (!this.demoCanvas || !this.demoImage) return;
    const ctx = this.demoCanvas.getContext("2d");
    const t = (now - this.demoStart) / 1000;
    const scale = 1.012 + Math.sin(t * 0.7) * 0.004;
    const dx = Math.sin(t * 0.9) * 2;
    const dy = Math.cos(t * 0.6) * 1.5;
    const iw = this.demoImage.naturalWidth || this.demoImage.width || DISPLAY_W;
    const ih = this.demoImage.naturalHeight || this.demoImage.height || DISPLAY_H;
    const cover = Math.max(DISPLAY_W / iw, DISPLAY_H / ih);
    const dw = iw * cover;
    const dh = ih * cover;
    ctx.save();
    ctx.fillStyle = "#171a18";
    ctx.fillRect(0, 0, DISPLAY_W, DISPLAY_H);
    ctx.translate(DISPLAY_W / 2 + dx, DISPLAY_H / 2 + dy);
    ctx.scale(scale, scale);
    ctx.drawImage(this.demoImage, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }

  detect(now) {
    if (!this.landmarker || !this.source) return;
    const sw = this.source.videoWidth || this.source.width || DISPLAY_W;
    const sh = this.source.videoHeight || this.source.height || DISPLAY_H;
    if (!sw || !sh) return;
    const ts = Math.max(now, this.lastTimestamp + 1);
    this.lastTimestamp = ts;
    let result;
    try {
      result = this.landmarker.detectForVideo(this.source, ts);
    } catch (err) {
      this.onError(err);
      return;
    }
    const raw = result?.faceLandmarks || [];
    const cover = this.coverTransform(sw, sh);
    const faces = raw
      .map((landmarks, index) => {
        const box = this.boxFor(landmarks, sw, sh, cover);
        return { index, landmarks, box, area: box.w * box.h };
      })
      .filter((face) => face.box.w > 8 && face.box.h > 8)
      .sort((a, b) => b.area - a.area)
      .slice(0, 2)
      .sort((a, b) => this.visualX(a.box) - this.visualX(b.box));

    const scored = faces.map((face, i) => {
      let score = null;
      try {
        score = scoreFace(face.landmarks, { width: sw, height: sh });
      } catch {
        score = null;
      }
      // Head pose comes from the face frame scoreFace measured in (yaw and
      // pitch in degrees). The old nose-offset estimate was fooled by roll:
      // a turned, tilted head could read as square to the camera.
      const pose = poseCheck(score);
      return {
        ...face,
        slot: i === 0 ? "a" : "b",
        score,
        poseYaw: score?.details?.yaw ?? null,
        posePitch: score?.details?.pitch ?? null,
        poseOk: pose.ok,
        poseIssue: pose.issue,
        displayBox: this.toDisplayBox(face.box),
        center: this.toDisplayPoint(face.box.cx, face.box.cy),
      };
    });

    this.lastRawFaces = scored;
    this.lastFaces = scored;
    this.lastFaceAt = now;
    this.processScan(now, scored);

    if (now - this.lastFaceEmit > 80) {
      this.lastFaceEmit = now;
      this.emitFaces();
    }
  }

  emitFaces(force = false) {
    if (!this.onFaces) return;
    const faces = this.lastFaces.map((face) => ({
      slot: face.slot,
      score: face.score,
      poseOk: face.poseOk,
      poseIssue: face.poseIssue,
      poseYaw: face.poseYaw,
      posePitch: face.posePitch,
      box: face.displayBox,
      center: face.center,
    }));
    const fair = this.fairness(faces);
    const soloFair = this.soloFairness(faces);
    this.onFaces({
      count: faces.length,
      faces,
      fair,
      soloFair,
      poseOk: faces.length > 0 && faces.every((face) => face.poseOk),
      poseIssue: faces.find((face) => !face.poseOk)?.poseIssue || null,
      locked: fair.ok && faces.length === 2 && performance.now() - this.lastFaceAt < 400,
      soloLocked: soloFair.ok && faces.length === 1 && performance.now() - this.lastFaceAt < 400,
      demo: this.sourceKind === "demo",
      scanning: !!this.scanSession,
      force,
    });
  }

  soloFairness(faces) {
    if (faces.length === 0) {
      return { ok: false, reason: "NO FACE DETECTED" };
    }
    if (faces.length > 1) {
      return { ok: false, reason: "ONE FACE ONLY · STEP OUT OF FRAME, PARTNER" };
    }
    const face = faces[0];
    const hRatio = face.box.h / DISPLAY_H;
    const cx = face.center.x / DISPLAY_W;
    const cy = face.center.y / DISPLAY_H;
    if (hRatio < 0.16) return { ok: false, reason: "MOVE CLOSER · FACE TOO SMALL" };
    if (cx < 0.16 || cx > 0.84) return { ok: false, reason: "CENTER YOUR FACE IN THE BRACKETS" };
    if (cy < 0.18 || cy > 0.82) return { ok: false, reason: "EYES LEVEL WITH THE BRACKETS" };
    return { ok: true, reason: "ONE FACE · LOCKED", hRatio };
  }

  fairness(faces) {
    if (faces.length < 2) {
      return { ok: false, reason: faces.length === 1 ? "ONE FACE IN FRAME · NEED TWO" : "NO FACES DETECTED" };
    }
    const [a, b] = faces;
    const hRatio = Math.max(a.box.h, b.box.h) / Math.max(1, Math.min(a.box.h, b.box.h));
    const centerGap = Math.abs(a.center.x - b.center.x) / DISPLAY_W;
    const minHeight = Math.min(a.box.h, b.box.h) / DISPLAY_H;
    if (minHeight < 0.13) return { ok: false, reason: "MOVE CLOSER · FACES TOO SMALL" };
    if (centerGap < 0.16) return { ok: false, reason: "SPACE OUT · FACES OVERLAP" };
    if (hRatio > 1.42) return { ok: false, reason: "MATCH THE DISTANCE · ONE FACE IS CLOSER" };
    return { ok: true, reason: "TWO FACES · DISTANCE MATCHED", hRatio, centerGap };
  }

  /* ---------------------------------------------------------------- */
  /* Scan                                                             */
  /* ---------------------------------------------------------------- */

  scan({ duration = 1800, minSamples = 22, onProgress = () => {}, onLive = () => {} } = {}) {
    if (this.scanSession) return this.scanSession.promise;
    if (this.lastFaces.length < 2) {
      return Promise.reject(new Error("Both faces must be visible before the scan starts."));
    }
    let resolve, reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.scanSession = {
      promise,
      resolve,
      reject,
      startedAt: performance.now(),
      duration,
      minSamples,
      samples: { a: [], b: [] },
      frame: 0,
      lostFrames: 0,
      onProgress,
      onLive,
      lastEmit: 0,
      finished: false,
    };
    this.scanSessionStart = performance.now();
    return promise;
  }

  scanSolo({ duration = 1800, minSamples = 22, onProgress = () => {}, onLive = () => {} } = {}) {
    if (this.scanSession) return this.scanSession.promise;
    if (this.lastFaces.length < 1) {
      return Promise.reject(new Error("Your face must be visible before the scan starts."));
    }
    let resolve, reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.scanSession = {
      promise,
      resolve,
      reject,
      mode: "solo",
      startedAt: performance.now(),
      duration,
      minSamples,
      samples: { solo: [] },
      frame: 0,
      lostFrames: 0,
      onProgress,
      onLive,
      lastEmit: 0,
      finished: false,
    };
    this.scanSessionStart = performance.now();
    return promise;
  }

  cancelScan(reason = "Scan cancelled.") {
    const scan = this.scanSession;
    if (!scan || scan.finished) return;
    scan.finished = true;
    this.scanSession = null;
    scan.reject(new Error(reason));
  }

  processScan(now, faces) {
    const scan = this.scanSession;
    if (!scan || scan.finished) return;
    // Every detection pass is one frame; both faces' samples from the same
    // pass share its index so the duel bootstrap can keep them paired.
    scan.frame += 1;

    if (scan.mode === "solo") {
      const soloElapsed = now - scan.startedAt;
      const soloFair = this.soloFairness(faces.map((f) => ({ box: f.displayBox, center: f.center })));
      const face = faces[0];
      if (faces.length === 1 && soloFair.ok && face?.poseOk && sampleUsable(face.score)) {
        face.score.weight = sampleWeight(face);
        face.score.frame = scan.frame;
        scan.samples.solo.push(face.score);
      } else {
        scan.lostFrames += 1;
      }
      const soloProgress = clamp(soloElapsed / scan.duration, 0, 1);
      if (now - scan.lastEmit > 90) {
        scan.lastEmit = now;
        const liveSolo = livePsl(scan.samples.solo);
        scan.onLive({
          progress: soloProgress,
          liveSolo,
          liveA: liveSolo,
          liveB: null,
          sampleSolo: scan.samples.solo.length,
          sampleA: scan.samples.solo.length,
          sampleB: 0,
          lostFrames: scan.lostFrames,
          fair: soloFair,
        });
        scan.onProgress({
          progress: soloProgress,
          sampleSolo: scan.samples.solo.length,
          sampleA: scan.samples.solo.length,
          sampleB: 0,
          lostFrames: scan.lostFrames,
        });
      }
      const soloEnough = scan.samples.solo.length >= scan.minSamples;
      if ((soloElapsed >= scan.duration && soloEnough) || soloElapsed >= scan.duration * 1.8 || scan.lostFrames > 40) {
        this.finishScan(scan.lostFrames > 40, soloEnough);
      }
      return;
    }

    const elapsed = now - scan.startedAt;
    const fair = this.fairness(faces.map((f) => ({ box: f.displayBox, center: f.center })));

    if (faces.length === 2 && fair.ok && faces.every((f) => f.poseOk)) {
      let pushed = 0;
      for (const face of faces) {
        if (sampleUsable(face.score)) {
          face.score.weight = sampleWeight(face);
          face.score.frame = scan.frame;
          scan.samples[face.slot].push(face.score);
          pushed += 1;
        }
      }
      if (!pushed) scan.lostFrames += 1;
    } else {
      scan.lostFrames += 1;
    }

    const progress = clamp(elapsed / scan.duration, 0, 1);
    if (now - scan.lastEmit > 90) {
      scan.lastEmit = now;
      const liveA = livePsl(scan.samples.a);
      const liveB = livePsl(scan.samples.b);
      scan.onLive({
        progress,
        liveA,
        liveB,
        sampleA: scan.samples.a.length,
        sampleB: scan.samples.b.length,
        lostFrames: scan.lostFrames,
        fair,
      });
      scan.onProgress({ progress, sampleA: scan.samples.a.length, sampleB: scan.samples.b.length, lostFrames: scan.lostFrames });
    }

    const enough = scan.samples.a.length >= scan.minSamples && scan.samples.b.length >= scan.minSamples;
    const hardStop = elapsed >= scan.duration * 1.8;
    const tooLost = scan.lostFrames > 40;
    if ((elapsed >= scan.duration && enough) || hardStop || tooLost) {
      this.finishScan(tooLost, enough);
    }
  }

  finishScan(tooLost, enough) {
    const scan = this.scanSession;
    if (!scan || scan.finished) return;
    scan.finished = true;
    if (scan.mode === "solo") {
      if (tooLost || !enough) {
        this.scanSession = null;
        scan.reject(new Error(tooLost ? "Face lost during the scan. Face the camera square-on and run it back." : "Not enough clean frames. Hold still and try again."));
        return;
      }
      const soloScore = medianScores(scan.samples.solo);
      const face = this.lastFaces[0] || null;
      const thumb = this.captureThumb(face);
      const result = {
        solo: soloScore,
        a: soloScore,
        b: null,
        thumbs: { solo: thumb, a: thumb, b: null },
        stability: { solo: stabilityOf(scan.samples.solo) },
        samples: { solo: scan.samples.solo.length, a: scan.samples.solo.length, b: 0 },
        source: this.sourceKind,
        slot: face?.slot || "a",
      };
      this.scanSession = null;
      scan.resolve(result);
      return;
    }
    if (tooLost || !enough) {
      this.scanSession = null;
      scan.reject(new Error(tooLost ? "Face lost during the scan. Both faces square to the camera, then run it back." : "Not enough clean frames. Hold still and try again."));
      return;
    }
    const a = medianScores(scan.samples.a);
    const b = medianScores(scan.samples.b);
    const thumbs = {
      a: this.captureThumb(this.lastFaces.find((f) => f.slot === "a")),
      b: this.captureThumb(this.lastFaces.find((f) => f.slot === "b")),
    };
    const stability = {
      a: stabilityOf(scan.samples.a),
      b: stabilityOf(scan.samples.b),
    };
    const result = {
      a,
      b,
      thumbs,
      stability,
      samples: { a: scan.samples.a.length, b: scan.samples.b.length },
      // Per-frame samples (weighted, frame-stamped) for the duel verdict.
      frames: { a: scan.samples.a, b: scan.samples.b },
      source: this.sourceKind,
    };
    this.scanSession = null;
    scan.resolve(result);
  }

  captureThumb(face) {
    if (!face || !this.ctx) return null;
    const box = face.displayBox;
    const padX = box.w * 0.32;
    const padY = box.h * 0.28;
    const sx = clamp(box.x - padX, 0, DISPLAY_W);
    const sy = clamp(box.y - padY, 0, DISPLAY_H);
    const sw = clamp(box.w + padX * 2, 1, DISPLAY_W - sx);
    const sh = clamp(box.h + padY * 2, 1, DISPLAY_H - sy);
    const out = document.createElement("canvas");
    out.width = 420;
    out.height = 520;
    const octx = out.getContext("2d");
    octx.fillStyle = "#0b0f0d";
    octx.fillRect(0, 0, out.width, out.height);
    const scale = Math.max(out.width / sw, out.height / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const dx = (out.width - dw) / 2;
    const dy = (out.height - dh) / 2;
    try {
      octx.drawImage(this.canvas, sx, sy, sw, sh, dx, dy, dw, dh);
    } catch {
      return null;
    }
    return out.toDataURL("image/jpeg", 0.84);
  }

  /* ---------------------------------------------------------------- */
  /* Rendering                                                        */
  /* ---------------------------------------------------------------- */

  coverTransform(sw, sh) {
    const scale = Math.max(DISPLAY_W / sw, DISPLAY_H / sh);
    return {
      scale,
      dx: (DISPLAY_W - sw * scale) / 2,
      dy: (DISPLAY_H - sh * scale) / 2,
      sw,
      sh,
    };
  }

  boxFor(landmarks, sw, sh, cover) {
    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    for (const lm of landmarks) {
      if (lm.x < minX) minX = lm.x;
      if (lm.x > maxX) maxX = lm.x;
      if (lm.y < minY) minY = lm.y;
      if (lm.y > maxY) maxY = lm.y;
    }
    const x = minX * sw * cover.scale + cover.dx;
    const y = minY * sh * cover.scale + cover.dy;
    const w = (maxX - minX) * sw * cover.scale;
    const h = (maxY - minY) * sh * cover.scale;
    return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
  }

  toDisplayBox(box) {
    if (!this.mirror) return { ...box };
    return { ...box, x: DISPLAY_W - box.x - box.w };
  }

  toDisplayPoint(x, y) {
    return { x: this.mirror ? DISPLAY_W - x : x, y };
  }

  visualX(box) {
    return this.mirror ? DISPLAY_W - (box.x + box.w / 2) : box.x + box.w / 2;
  }

  renderBase() {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.save();
    ctx.clearRect(0, 0, DISPLAY_W, DISPLAY_H);
    if (this.source) {
      const sw = this.source.videoWidth || this.source.width || DISPLAY_W;
      const sh = this.source.videoHeight || this.source.height || DISPLAY_H;
      const cover = this.coverTransform(sw, sh);
      ctx.translate(DISPLAY_W / 2, DISPLAY_H / 2);
      if (this.mirror) ctx.scale(-1, 1);
      ctx.translate(-DISPLAY_W / 2, -DISPLAY_H / 2);
      ctx.drawImage(this.source, cover.dx, cover.dy, sw * cover.scale, sh * cover.scale);
    } else {
      ctx.fillStyle = "#0b0f0d";
      ctx.fillRect(0, 0, DISPLAY_W, DISPLAY_H);
    }
    ctx.restore();
  }

  renderOverlay(now) {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.grid) this.drawGrid(ctx);
    if (!this.lastFaces.length) {
      this.drawNoFace(ctx);
      return;
    }
    const scanning = !!this.scanSession;
    const phase = scanning ? Math.floor((now - this.scanSessionStart) / 620) % 4 : -1;

    for (const face of this.lastFaces) {
      const color = PALETTE[face.slot] || PALETTE.bone;
      this.drawMesh(ctx, face, color);
      this.drawBrackets(ctx, face, color, scanning);
      this.drawTag(ctx, face, color, scanning);
      if (scanning) this.drawAnnotations(ctx, face, color, phase);
    }

    if (scanning) {
      const scan = this.scanSession;
      const progress = clamp((now - scan.startedAt) / scan.duration, 0, 1);
      this.drawScanBeam(ctx, progress);
      this.drawScanFooter(ctx, progress);
    }
  }

  drawGrid(ctx) {
    ctx.save();
    ctx.strokeStyle = this.scanSession ? PALETTE.gridStrong : PALETTE.grid;
    ctx.lineWidth = 1;
    const step = 80;
    for (let x = 0; x <= DISPLAY_W; x += step) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, DISPLAY_H);
      ctx.stroke();
    }
    for (let y = 0; y <= DISPLAY_H; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(DISPLAY_W, y + 0.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawNoFace(ctx) {
    ctx.save();
    ctx.fillStyle = "rgba(244,239,227,0.42)";
    ctx.font = "600 18px 'DM Mono', monospace";
    ctx.textAlign = "center";
    ctx.fillText("AWAITING SUBJECTS · FACE THE CAMERA", DISPLAY_W / 2, DISPLAY_H - 34);
    ctx.restore();
  }

  drawMesh(ctx, face, color) {
    const { landmarks, box } = face;
    const cover = this.coverTransform(
      this.source?.videoWidth || this.source?.width || DISPLAY_W,
      this.source?.videoHeight || this.source?.height || DISPLAY_H,
    );
    const px = (lm) => {
      const x = lm.x * cover.sw * cover.scale + cover.dx;
      const y = lm.y * cover.sh * cover.scale + cover.dy;
      return { x: this.mirror ? DISPLAY_W - x : x, y };
    };
    const path = (indices, close = false) => {
      ctx.beginPath();
      indices.forEach((i, n) => {
        const p = px(landmarks[i]);
        if (n === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      if (close) ctx.closePath();
      ctx.stroke();
    };
    ctx.save();
    ctx.strokeStyle = hexToRgba(color, MESH_ALPHA);
    ctx.lineWidth = 1.4;
    ctx.lineJoin = "round";
    path(FACE_OVAL, true);
    path(LIPS_OUTER, true);
    path(RIGHT_EYE, true);
    path(LEFT_EYE, true);
    path(RIGHT_BROW, false);
    path(LEFT_BROW, false);
    path(NOSE, false);
    path(JAWLINE, false);
    ctx.fillStyle = hexToRgba(color, 0.9);
    for (const i of KEY_DOTS) {
      const p = px(landmarks[i]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    // Face center crosshair.
    ctx.strokeStyle = hexToRgba(color, 0.8);
    ctx.lineWidth = 1.2;
    const cx = face.center.x;
    const cy = face.center.y;
    ctx.beginPath();
    ctx.moveTo(cx - 9, cy);
    ctx.lineTo(cx + 9, cy);
    ctx.moveTo(cx, cy - 9);
    ctx.lineTo(cx, cy + 9);
    ctx.stroke();
    ctx.restore();
  }

  drawBrackets(ctx, face, color, scanning) {
    const b = face.displayBox;
    const pad = Math.max(14, b.w * 0.1);
    const x = b.x - pad;
    const y = b.y - pad;
    const w = b.w + pad * 2;
    const h = b.h + pad * 2;
    const arm = Math.min(28, w * 0.18);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = scanning ? 3 : 2.2;
    ctx.setLineDash(scanning ? [] : [10, 6]);
    ctx.beginPath();
    // top-left
    ctx.moveTo(x, y + arm);
    ctx.lineTo(x, y);
    ctx.lineTo(x + arm, y);
    // top-right
    ctx.moveTo(x + w - arm, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + arm);
    // bottom-right
    ctx.moveTo(x + w, y + h - arm);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x + w - arm, y + h);
    // bottom-left
    ctx.moveTo(x + arm, y + h);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x, y + h - arm);
    ctx.stroke();
    ctx.restore();
  }

  drawTag(ctx, face, color, scanning) {
    const b = face.displayBox;
    const label = (this.labels[face.slot] || face.slot).toUpperCase().slice(0, 16);
    const tag = `P${face.slot === "a" ? "1" : "2"} · ${label}`;
    const psl = face.score ? face.score.psl.toFixed(1) : "—";
    const text = scanning ? `${tag} · ${psl}` : tag;
    ctx.save();
    ctx.font = "700 17px 'DM Mono', monospace";
    const width = Math.max(150, ctx.measureText(text).width + 26);
    const x = clamp(b.x - 14, 12, DISPLAY_W - width - 12);
    const y = clamp(b.y - 46, 12, DISPLAY_H - 40);
    ctx.fillStyle = "rgba(11,15,13,0.86)";
    ctx.fillRect(x, y, width, 30);
    ctx.fillStyle = color;
    ctx.fillRect(x, y, 5, 30);
    ctx.fillStyle = PALETTE.bone;
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + 14, y + 16);
    if (!scanning) {
      ctx.fillStyle = hexToRgba(color, 0.9);
      ctx.fillRect(x + width - 8, y + 8, 4, 14);
    }
    ctx.restore();
  }

  drawAnnotations(ctx, face, color, phase) {
    const { landmarks } = face;
    const cover = this.coverTransform(
      this.source?.videoWidth || this.source?.width || DISPLAY_W,
      this.source?.videoHeight || this.source?.height || DISPLAY_H,
    );
    const px = (i) => {
      const lm = landmarks[i];
      const x = lm.x * cover.sw * cover.scale + cover.dx;
      const y = lm.y * cover.sh * cover.scale + cover.dy;
      return { x: this.mirror ? DISPLAY_W - x : x, y };
    };
    ctx.save();
    ctx.strokeStyle = hexToRgba(color, 0.85);
    ctx.fillStyle = hexToRgba(color, 0.92);
    ctx.lineWidth = 1.6;
    ctx.font = "700 13px 'DM Mono', monospace";
    ctx.textAlign = "left";
    const b = face.displayBox;
    const labelAt = (text, x, y) => {
      const w = ctx.measureText(text).width + 14;
      ctx.fillStyle = "rgba(11,15,13,0.8)";
      ctx.fillRect(x, y - 13, w, 22);
      ctx.fillStyle = color;
      ctx.fillText(text, x + 7, y + 2);
    };
    if (phase === 0) {
      const top = px(10);
      const chin = px(152);
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(top.x, top.y - 20);
      ctx.lineTo(chin.x, chin.y + 20);
      ctx.stroke();
      labelAt("SYMMETRY AXIS", b.x + b.w + 18, b.y + 30);
    } else if (phase === 1) {
      const outer = px(33);
      const inner = px(133);
      ctx.beginPath();
      ctx.moveTo(outer.x, outer.y);
      ctx.lineTo(inner.x, inner.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(outer.x, outer.y, 4, 0, Math.PI * 2);
      ctx.stroke();
      const tilt = face.score?.details?.canthalTilt;
      labelAt(`CANTHAL ${tilt != null ? `${tilt > 0 ? "+" : ""}${tilt.toFixed(1)}°` : "—"}`, b.x + b.w + 18, b.y + 64);
    } else if (phase === 2) {
      const jr = px(172);
      const jl = px(397);
      const chin = px(152);
      ctx.beginPath();
      ctx.moveTo(jr.x, jr.y);
      ctx.lineTo(chin.x, chin.y);
      ctx.lineTo(jl.x, jl.y);
      ctx.stroke();
      const g = face.score?.details?.gonial;
      labelAt(`GONIAL ${g != null ? `${g.toFixed(0)}°` : "—"}`, b.x + b.w + 18, b.y + 98);
    } else {
      const top = px(10);
      const eye = px(168);
      const nose = px(2);
      const chin = px(152);
      ctx.setLineDash([4, 6]);
      for (const p of [top, eye, nose, chin]) {
        ctx.beginPath();
        ctx.moveTo(b.x - 18, p.y);
        ctx.lineTo(b.x + b.w + 18, p.y);
        ctx.stroke();
      }
      labelAt("THIRDS · RATIOS", b.x + b.w + 18, b.y + 132);
    }
    ctx.restore();
  }

  drawScanBeam(ctx, progress) {
    const y = 40 + progress * (DISPLAY_H - 80);
    ctx.save();
    const grad = ctx.createLinearGradient(0, y - 60, 0, y + 6);
    grad.addColorStop(0, "rgba(200,255,61,0)");
    grad.addColorStop(1, "rgba(200,255,61,0.16)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, y - 60, DISPLAY_W, 66);
    ctx.strokeStyle = "rgba(200,255,61,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(DISPLAY_W, y + 0.5);
    ctx.stroke();
    ctx.restore();
  }

  drawScanFooter(ctx, progress) {
    ctx.save();
    ctx.fillStyle = "rgba(11,15,13,0.82)";
    ctx.fillRect(0, DISPLAY_H - 54, DISPLAY_W, 54);
    ctx.fillStyle = PALETTE.bone;
    ctx.font = "700 15px 'DM Mono', monospace";
    ctx.fillText(`SCANNING ${String(Math.round(progress * 100)).padStart(3, "0")}%`, 26, DISPLAY_H - 22);
    ctx.fillStyle = PALETTE.a;
    ctx.fillRect(DISPLAY_W - 26 - 360, DISPLAY_H - 34, 360 * progress, 10);
    ctx.strokeStyle = "rgba(244,239,227,0.35)";
    ctx.strokeRect(DISPLAY_W - 26 - 360, DISPLAY_H - 34, 360, 10);
    ctx.restore();
  }
}

function hexToRgba(hex, alpha) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}
