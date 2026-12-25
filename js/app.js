/**
 * OMOGGLE — app controller.
 *
 * Owns the arena state machine, the two local profiles, the Elo ledger, and
 * every render pass. The face math lives in scoring.js; the camera and
 * MediaPipe plumbing lives in face-engine.js. Everything here is local.
 */

import { FaceEngine } from "./face-engine.js";
import {
  eloDelta,
  tierForElo,
  rankProfiles,
  pslFromRaw,
  judgeDuel,
  DRAW_BAND,
  PSL_CURVE_VERSION,
  TIERS,
  START_ELO,
  METRIC_META,
} from "./scoring.js";
import { Audio } from "./audio.js";

/* -------------------------------------------------------------------------- */
/* Constants and elements                                                     */
/* -------------------------------------------------------------------------- */

const STORAGE_KEY = "omegal.v1";
const MAX_HISTORY = 60;
const COUNTDOWN_STEP = 720;
const SCAN_DURATION = 2000;
const SCAN_MIN_SAMPLES = 24;
const MAX_SOLO = 60;
const SOLO_DEMO_URL = new URL("../assets/demo/demo-solo.jpg", import.meta.url).href;
const METRIC_KEYS = ["symmetry", "jaw", "eyes", "harmony"];
const VIEW_NAMES = ["arena", "ladder", "ledger", "verdict"];

// Solo bands by PSL. Defined up here because loading saved state reads them.
const SOLO_BANDS = [
  { min: 8.5, name: "Chadlite", short: "CHADLITE", color: "#f0b24a", title: "Certified model tier.", blurb: "Top-shelf territory. The camera does not hand this out often." },
  { min: 7.5, name: "HTN", short: "HTN", color: "#e6dc72", title: "Above average. Genuinely.", blurb: "Better than most faces this lens has ever graded." },
  { min: 6.0, name: "MTN", short: "MTN", color: "#b9e36b", title: "Right in the middle, leaning up.", blurb: "Dead-center normal with signs of life. Respectable." },
  { min: 4.5, name: "LTN", short: "LTN", color: "#8fc7a8", title: "Below average, officially.", blurb: "The lab does not sugarcoat, but subgrades move with light and angle." },
  { min: 3.0, name: "Sub3", short: "SUB3", color: "#b98a54", title: "Rough territory.", blurb: "Deep in the calibration zone. Better light often buys a full point." },
  { min: -Infinity, name: "Molecule", short: "MOL", color: "#b8c4bd", title: "Bottom of the calibration range.", blurb: "Either a brutal angle or a very honest lens. Retake it with better light." },
];

const $ = (id) => document.getElementById(id);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const el = {
  soundBtn: $("soundBtn"),
  tabs: $$(".tab"),
  brand: document.querySelector(".brand"),

  viewArena: $("view-arena"),
  viewVerdict: $("view-verdict"),
  viewLadder: $("view-ladder"),
  viewLedger: $("view-ledger"),

  submissionNo: $("submissionNo"),
  feedLed: $("feedLed"),
  feedStatus: $("feedStatus"),
  feedFrame: $("feedFrame"),
  camera: $("camera"),
  stageCanvas: $("stageCanvas"),
  feedIdle: $("feedIdle"),
  idleArmBtn: $("idleArmBtn"),
  idleDemoBtn: $("idleDemoBtn"),
  feedLoading: $("feedLoading"),
  loadingText: $("loadingText"),
  countdown: $("countdown"),
  countNum: $("countNum"),
  countSub: $("countSub"),
  scanHud: $("scanHud"),
  scanPercent: $("scanPercent"),
  scanBar: $("scanBar"),
  scanNote: $("scanNote"),
  scanSamples: $("scanSamples"),
  feedBadge: $("feedBadge"),
  feedHint: $("feedHint"),
  mirrorBtn: $("mirrorBtn"),
  gridBtn: $("gridBtn"),
  feedDemoBtn: $("feedDemoBtn"),

  nameA: $("nameA"),
  nameB: $("nameB"),
  tierA: $("tierA"),
  tierB: $("tierB"),
  eloA: $("eloA"),
  eloB: $("eloB"),
  recordA: $("recordA"),
  recordB: $("recordB"),
  streakA: $("streakA"),
  streakB: $("streakB"),
  ledA: $("ledA"),
  ledB: $("ledB"),
  stateA: $("stateA"),
  stateB: $("stateB"),

  fairness: $("fairness"),
  fairTitle: $("fairTitle"),
  fairNote: $("fairNote"),
  fairCode: $("fairCode"),
  primaryBtn: $("primaryBtn"),
  primaryText: $("primaryText"),
  swapBtn: $("swapBtn"),
  sheetDemoBtn: $("sheetDemoBtn"),
  sheetNoteText: $("sheetNoteText"),
  tierMini: $("tierMini"),

  statDuels: $("statDuels"),
  statTop: $("statTop"),
  statLadder: $("statLadder"),

  backToLab: $("backToLab"),
  verdictKicker: $("verdictKicker"),
  verdictDemo: $("verdictDemo"),
  verdictTitle: $("verdictTitle"),
  verdictSub: $("verdictSub"),
  verdictLadderBtn: $("verdictLadderBtn"),
  rematchBtn: $("rematchBtn"),
  shareBtn: $("shareBtn"),
  slabA: $("slabA"),
  slabB: $("slabB"),
  gradeA: $("gradeA"),
  gradeB: $("gradeB"),
  subgradesA: $("subgradesA"),
  subgradesB: $("subgradesB"),
  serialA: $("serialA"),
  serialB: $("serialB"),
  stabilityA: $("stabilityA"),
  stabilityB: $("stabilityB"),
  photoA: $("photoA"),
  photoB: $("photoB"),
  slabNameA: $("slabNameA"),
  slabNameB: $("slabNameB"),
  slabTierA: $("slabTierA"),
  slabTierB: $("slabTierB"),
  eloBeforeA: $("eloBeforeA"),
  eloBeforeB: $("eloBeforeB"),
  eloAfterA: $("eloAfterA"),
  eloAfterB: $("eloAfterB"),
  deltaA: $("deltaA"),
  deltaB: $("deltaB"),
  dominantA: $("dominantA"),
  dominantB: $("dominantB"),
  flawA: $("flawA"),
  flawB: $("flawB"),
  stampA: $("stampA"),
  stampB: $("stampB"),
  deltaTicket: $("deltaTicket"),
  deltaValue: $("deltaValue"),
  readoutNote: $("readoutNote"),
  metricRows: $("metricRows"),
  confidenceNote: $("confidenceNote"),

  codeA: $("codeA"),
  modeDuoBtn: $("modeDuoBtn"),
  modeSoloBtn: $("modeSoloBtn"),
  modeHint: $("modeHint"),
  soloResult: $("soloResult"),
  soloKicker: $("soloKicker"),
  soloDemoBadge: $("soloDemoBadge"),
  soloSlab: $("soloSlab"),
  soloGrade: $("soloGrade"),
  soloSubgrades: $("soloSubgrades"),
  soloSerial: $("soloSerial"),
  soloStability: $("soloStability"),
  soloPhoto: $("soloPhoto"),
  soloName: $("soloName"),
  soloTier: $("soloTier"),
  soloDominant: $("soloDominant"),
  soloFlaw: $("soloFlaw"),
  soloStamp: $("soloStamp"),
  soloResultTitle: $("soloResultTitle"),
  soloScoreLine: $("soloScoreLine"),
  soloVerdict: $("soloVerdict"),
  soloDetailLine: $("soloDetailLine"),
  soloReadoutNote: $("soloReadoutNote"),
  soloMetricRows: $("soloMetricRows"),
  soloConfidence: $("soloConfidence"),
  soloRematchBtn: $("soloRematchBtn"),
  soloCopyBtn: $("soloCopyBtn"),
  soloHistoryStats: $("soloHistoryStats"),
  soloHistoryList: $("soloHistoryList"),
  soloHistoryEmpty: $("soloHistoryEmpty"),

  ladderCount: $("ladderCount"),
  ladderTopGrade: $("ladderTopGrade"),
  ladderPositional: $("ladderPositional"),
  tierRail: $("tierRail"),
  ladderFilterLabel: $("ladderFilterLabel"),
  resetLadderBtn: $("resetLadderBtn"),
  resetConfirm: $("resetConfirm"),
  cancelReset: $("cancelReset"),
  confirmReset: $("confirmReset"),
  ladderList: $("ladderList"),

  ledgerCount: $("ledgerCount"),
  ledgerBiggest: $("ledgerBiggest"),
  ledgerLatest: $("ledgerLatest"),
  clearLedgerBtn: $("clearLedgerBtn"),
  clearConfirm: $("clearConfirm"),
  cancelClear: $("cancelClear"),
  confirmClear: $("confirmClear"),
  ledgerList: $("ledgerList"),
  ledgerEmpty: $("ledgerEmpty"),
  ledgerCta: $("ledgerCta"),

  toast: $("toast"),
  toastText: $("toastText"),
};

const idleKicker = document.querySelector(".idle-kicker");
const idleCopy = document.querySelector(".idle-copy");
const idleCopyDefault = idleCopy ? idleCopy.textContent : "";
const feedHintDefault = el.feedHint ? el.feedHint.textContent : "";

/* -------------------------------------------------------------------------- */
/* State                                                                      */
/* -------------------------------------------------------------------------- */

let state = loadState();
let engine = null;
let phase = "idle";
let latestFaces = emptyFaces();
let currentResult = null;
let currentThumbs = { a: null, b: null };
let mode = "duo";
let currentSolo = Array.isArray(state.solo) && state.solo.length ? state.solo[0] : null;
let currentSoloThumb = null;
let isDemo = false;
let ladderFilter = "all";
let armToken = 0;
let battleToken = 0;
let lastView = null;
let saveTimer = 0;
let saveWarned = false;
let toastTimer = 0;
let lastEngineErrorAt = 0;

function emptyFaces() {
  return {
    count: 0,
    faces: [],
    fair: { ok: false, reason: "NO FACES DETECTED" },
    soloFair: { ok: false, reason: "NO FACE DETECTED" },
    poseOk: false,
    locked: false,
    soloLocked: false,
    demo: false,
    scanning: false,
  };
}

function uid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function makeProfile(name, id) {
  return {
    id: id || uid(),
    name,
    elo: START_ELO,
    wins: 0,
    losses: 0,
    draws: 0,
    duels: 0,
    streak: 0,
    lastResult: null,
    lastAt: null,
  };
}

function defaultState() {
  const a = makeProfile("PLAYER A");
  const b = makeProfile("PLAYER B");
  return {
    version: 1,
    profiles: [a, b],
    slots: { a: a.id, b: b.id },
    history: [],
    solo: [],
    settings: { sound: false, mirror: true, grid: true },
  };
}

function sanitizeName(value, fallback) {
  const cleaned = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 18);
  return cleaned || fallback;
}

function intOr(value, fallback, min = 0, max = 1e9) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function round1(value) {
  return Math.round((Number(value) || 0) * 10) / 10;
}

function cleanProfile(raw, fallbackName) {
  const base = makeProfile(fallbackName);
  if (!raw || typeof raw !== "object") return base;
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : base.id,
    name: sanitizeName(raw.name, fallbackName),
    elo: intOr(raw.elo, START_ELO, -1e9, 1e9),
    wins: intOr(raw.wins, 0),
    losses: intOr(raw.losses, 0),
    draws: intOr(raw.draws, 0),
    duels: intOr(raw.duels, 0),
    streak: intOr(raw.streak, 0, -1e9, 1e9),
    lastResult: ["W", "L", "D"].includes(raw.lastResult) ? raw.lastResult : null,
    lastAt: typeof raw.lastAt === "string" && Number.isFinite(Date.parse(raw.lastAt)) ? raw.lastAt : null,
  };
}

/**
 * True when a saved side was graded on an older PSL curve and still has the
 * raw composite needed to regrade it.
 */
function needsRegrade(side) {
  return !!side && side.scale !== PSL_CURVE_VERSION && Number(side.raw) > 0;
}

function cleanSide(raw, fallbackName) {
  const source = raw && typeof raw === "object" ? raw : {};
  const metrics = source.metrics && typeof source.metrics === "object" ? source.metrics : {};
  // Subgrades are always drawn on the current curve (fmtGrade), so a grade
  // from an older curve is re-read from its raw composite to match them.
  const psl = needsRegrade(source) ? pslFromRaw(round1(source.raw)) : source.psl;
  return {
    profileId: typeof source.profileId === "string" ? source.profileId : "",
    name: sanitizeName(source.name, fallbackName),
    psl: round1(psl),
    raw: round1(source.raw),
    scale: PSL_CURVE_VERSION,
    metrics: {
      symmetry: round1(metrics.symmetry),
      jaw: round1(metrics.jaw),
      eyes: round1(metrics.eyes),
      harmony: round1(metrics.harmony),
    },
    eloBefore: intOr(source.eloBefore, START_ELO),
    eloAfter: intOr(source.eloAfter, START_ELO),
    delta: intOr(source.delta, 0, -1e9, 1e9),
    tier: String(source.tier || "LTN"),
    tierName: String(source.tierName || "LTN"),
    tierColor: String(source.tierColor || "#8fc7a8"),
    tierBefore: String(source.tierBefore || "LTN"),
    stability: intOr(source.stability, 0, 0, 100),
    samples: intOr(source.samples, 0),
    dominantKey: METRIC_KEYS.includes(source.dominantKey) ? source.dominantKey : "symmetry",
    dominantLabel: String(source.dominantLabel || METRIC_META.symmetry.ideal),
    flawKey: METRIC_KEYS.includes(source.flawKey) ? source.flawKey : "symmetry",
    flawLabel: String(source.flawLabel || METRIC_META.symmetry.flaw),
  };
}

function cleanHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        !entry.demo &&
        entry.a &&
        entry.b &&
        Number.isFinite(Number(entry.a.psl)) &&
        Number.isFinite(Number(entry.b.psl)),
    )
    .slice(0, MAX_HISTORY)
    .map((entry) => {
      const winner = ["a", "b", "draw"].includes(entry.winner) ? entry.winner : "draw";
      // Entries from before the confidence-aware judge have no call or
      // confidence: they were margin-only, so a draw there was "even".
      const call = winner === "draw" ? (entry.call === "noise" ? "noise" : "even") : "mog";
      const confidence =
        typeof entry.confidence === "number" && Number.isFinite(entry.confidence)
          ? Math.min(1, Math.max(0, entry.confidence))
          : null;
      const a = cleanSide(entry.a, "PLAYER A");
      const b = cleanSide(entry.b, "PLAYER B");
      // A regraded duel's margin is the gap between its regraded grades. The
      // verdict and Elo stand as recorded; the curve is monotonic, so the
      // leader is still the leader.
      const margin =
        needsRegrade(entry.a) || needsRegrade(entry.b) ? round1(Math.abs(a.psl - b.psl)) : round1(entry.margin);
      return {
        id: String(entry.id || uid()),
        at: Number.isFinite(Date.parse(entry.at)) ? new Date(entry.at).toISOString() : new Date().toISOString(),
        serial: Math.max(0, Math.round(Number(entry.serial) || 0)),
        demo: false,
        winner,
        margin,
        call,
        leader: ["a", "b"].includes(entry.leader) ? entry.leader : winner === "draw" ? null : winner,
        confidence,
        source: entry.source === "demo" ? "demo" : "camera",
        samples: {
          a: intOr(entry.samples?.a, 0),
          b: intOr(entry.samples?.b, 0),
        },
        a,
        b,
      };
    });
}

function cleanSoloEntry(raw) {
  if (!raw || typeof raw !== "object" || raw.demo) return null;
  if (!Number.isFinite(Number(raw.psl))) return null;
  const side = cleanSide(raw, "YOU");
  // The solo band is read off the grade, so a regraded score moves band too.
  const band = needsRegrade(raw) ? soloBandFor(side.psl) : null;
  const det = raw.details && typeof raw.details === "object" ? raw.details : {};
  const numOrNull = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const details = {
    canthalTilt: numOrNull(det.canthalTilt),
    gonial: numOrNull(det.gonial),
    jawRatio: numOrNull(det.jawRatio),
    symmetryError: numOrNull(det.symmetryError),
  };
  return {
    id: String(raw.id || uid()),
    at: Number.isFinite(Date.parse(raw.at)) ? new Date(raw.at).toISOString() : new Date().toISOString(),
    serial: Math.max(0, Math.round(Number(raw.serial) || 0)),
    demo: false,
    name: side.name,
    psl: side.psl,
    raw: side.raw,
    scale: side.scale,
    metrics: side.metrics,
    tier: band ? band.short : side.tier,
    tierName: band ? band.name : side.tierName,
    tierColor: band ? band.color : side.tierColor,
    stability: side.stability,
    samples: side.samples,
    dominantKey: side.dominantKey,
    dominantLabel: side.dominantLabel,
    flawKey: side.flawKey,
    flawLabel: side.flawLabel,
    details,
  };
}

function cleanSolo(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(cleanSoloEntry).filter(Boolean).slice(0, MAX_SOLO);
}

function loadState() {
  const base = defaultState();
  let raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
  } catch {
    return base;
  }
  if (!raw || typeof raw !== "object") return base;

  const profiles =
    Array.isArray(raw.profiles) && raw.profiles.length >= 2
      ? [cleanProfile(raw.profiles[0], "PLAYER A"), cleanProfile(raw.profiles[1], "PLAYER B")]
      : base.profiles;
  if (profiles[0].id === profiles[1].id) profiles[1].id = uid();

  const slotsRaw = raw.slots && typeof raw.slots === "object" ? raw.slots : {};
  const slots = {
    a: profiles.some((p) => p.id === slotsRaw.a) ? slotsRaw.a : profiles[0].id,
    b: profiles.some((p) => p.id === slotsRaw.b) ? slotsRaw.b : profiles[1].id,
  };
  if (slots.a === slots.b) {
    slots.a = profiles[0].id;
    slots.b = profiles[1].id;
  }

  return {
    version: 1,
    profiles,
    slots,
    history: cleanHistory(raw.history),
    solo: cleanSolo(raw.solo),
    settings: {
      sound: !!raw.settings?.sound,
      mirror: raw.settings?.mirror !== false,
      grid: raw.settings?.grid !== false,
    },
  };
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    saveWarned = false;
  } catch (err) {
    console.warn("OMOGGLE: could not persist state", err);
    if (!saveWarned) {
      saveWarned = true;
      toast("Could not save locally — browser storage is unavailable or full.", true);
    }
  }
}

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 180);
}

function profileFor(slot) {
  const id = state.slots[slot];
  return state.profiles.find((p) => p.id === id) || state.profiles[slot === "a" ? 0 : 1];
}

function displayName(slot) {
  const fallback = slot === "a" ? "PLAYER A" : "PLAYER B";
  return sanitizeName(profileFor(slot)?.name, fallback);
}

/* -------------------------------------------------------------------------- */
/* Formatting helpers                                                         */
/* -------------------------------------------------------------------------- */

function node(tag, className, text) {
  const out = document.createElement(tag);
  if (className) out.className = className;
  if (text != null) out.textContent = text;
  return out;
}

function pad(value, width) {
  return String(Math.max(0, Math.round(Number(value) || 0))).padStart(width, "0");
}

function fmtGrade(raw) {
  // Subgrades are stored as 0–100 raws but displayed on the PSL curve, the
  // same scale as the headline grade, so the weighted average of the four
  // displayed subgrades lands on (approximately) the final PSL.
  return pslFromRaw(Number(raw) || 0).toFixed(1);
}

function stabilityWord(value) {
  const n = Number(value) || 0;
  if (n >= 82) return "STABLE";
  if (n >= 65) return "FIRM";
  if (n >= 45) return "FAIR";
  return "NOISY";
}

function deltaLabel(delta) {
  const n = Math.round(Number(delta) || 0);
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return "±0";
}

/** The old margin-only rule, for a scan that came back without its frames. */
function marginOnlyVerdict(pslA, pslB) {
  const diff = round1(round1(pslA) - round1(pslB));
  const margin = Math.abs(diff);
  const leader = diff > 0 ? "a" : diff < 0 ? "b" : null;
  const call = margin <= DRAW_BAND ? "even" : "mog";
  return { winner: call === "mog" ? leader : "draw", call, leader, margin, confidence: null };
}

/** "mog", "even" (inside the draw band) or "noise" (inside scan noise). */
function entryCall(entry) {
  if (entry.winner !== "draw") return "mog";
  return entry.call === "noise" ? "noise" : "even";
}

/**
 * Call confidence as a percentage, capped at 99: the bootstrap only sees
 * noise inside the scan, so it never earns certainty.
 */
function confidenceLabel(confidence) {
  if (typeof confidence !== "number" || !Number.isFinite(confidence)) return null;
  return `${Math.min(99, Math.round(confidence * 100))}%`;
}

function poseButtonLabel(issue) {
  return issue === "chin-down" || issue === "chin-up" ? "Level your chin" : "Face the camera";
}

/** What to tell a subject whose head is too far off the lens. */
function poseHint(issue) {
  if (issue === "chin-down") {
    return {
      chip: "CHIN UP",
      title: "LIFT YOUR CHIN",
      copy: "Chin is tipped toward the chest. Lift it until your eyes are level with the lens.",
      hint: "Lift your chin · tilted frames don't count",
    };
  }
  if (issue === "chin-up") {
    return {
      chip: "CHIN DOWN",
      title: "LOWER YOUR CHIN",
      copy: "Chin is tipped up. Lower it until your eyes are level with the lens.",
      hint: "Lower your chin · tilted frames don't count",
    };
  }
  return {
    chip: "FACE THE LENS",
    title: "TURN TO FACE THE CAMERA",
    copy: "Square up to the lens so both sides of the face are in view.",
    hint: "Face the camera · turned frames don't count",
  };
}

function restartAnimation(target) {
  if (!target) return;
  target.style.animation = "none";
  void target.offsetWidth;
  target.style.animation = "";
}

function soloBandFor(psl) {
  const value = Number(psl) || 0;
  return SOLO_BANDS.find((band) => value >= band.min) || SOLO_BANDS[SOLO_BANDS.length - 1];
}

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const DATE_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "2-digit" });

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${DATE_FMT.format(date).toUpperCase()} · ${hh}:${mm}`;
}

function relativeTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000));
  if (minutes < 1) return "JUST NOW";
  if (minutes < 60) return `${minutes}M AGO`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}H AGO`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}D AGO`;
  return DATE_FMT.format(date).toUpperCase();
}

function shortAge(iso) {
  return relativeTime(iso).replace(" AGO", "").replace("JUST NOW", "NOW");
}

function tierForProfile(profile, ranked, total) {
  const row = ranked.find((item) => item.id === profile.id);
  return tierForElo(profile.elo, { rank: row?.rank ?? null, total });
}

function highestGrade(history = state.history) {
  let best = null;
  for (const entry of history) {
    for (const side of [entry.a, entry.b]) {
      const value = Number(side?.psl);
      if (Number.isFinite(value) && (best == null || value > best)) best = value;
    }
  }
  return best;
}

function renderAll() {
  renderFighters();
  renderStats();
  renderTierMini();
  renderLadder();
  renderLedger();
  updateSoundUI();
  updateModeButtons();
  updatePrimary();
}

/* -------------------------------------------------------------------------- */
/* Sheet, stats, tier strip                                                   */
/* -------------------------------------------------------------------------- */

function renderFighters() {
  const ranked = rankProfiles(state.profiles);
  const total = state.profiles.length;

  for (const slot of ["a", "b"]) {
    const profile = profileFor(slot);
    if (!profile) continue;
    const input = slot === "a" ? el.nameA : el.nameB;
    if (input && document.activeElement !== input) input.value = profile.name;

    const tier = tierForProfile(profile, ranked, total);
    const tierEl = slot === "a" ? el.tierA : el.tierB;
    const eloEl = slot === "a" ? el.eloA : el.eloB;
    const recordEl = slot === "a" ? el.recordA : el.recordB;
    const streakEl = slot === "a" ? el.streakA : el.streakB;

    if (slot === "a" && mode === "solo") {
      tierEl.textContent = currentSolo ? currentSolo.tier : "SOLO";
      tierEl.title = currentSolo ? `${currentSolo.tierName} — last solo score` : "No solo score yet";
      tierEl.style.borderColor = currentSolo?.tierColor || "";
    } else {
      tierEl.textContent = tier.short;
      tierEl.title = `${tier.name} — ${tier.note}`;
      tierEl.style.borderColor = tier.color;
    }
    eloEl.textContent = String(Math.round(profile.elo));
    recordEl.textContent = `${profile.wins}–${profile.losses}–${profile.draws}`;

    const streak = Number(profile.streak) || 0;
    streakEl.textContent = streak > 0 ? `+${streak}` : streak < 0 ? `−${Math.abs(streak)}` : "0";
    streakEl.style.color = streak > 0 ? "var(--a-ink)" : streak < 0 ? "var(--b-ink)" : "";
  }
}

function renderStats() {
  const top = highestGrade();
  el.statDuels.textContent = String(state.history.length);
  el.statTop.textContent = top == null ? "—" : top.toFixed(1);
  el.statLadder.textContent = String(state.profiles.length);
  el.submissionNo.textContent = pad(state.history.length + 1, 3);
}

function renderTierMini() {
  const bands = TIERS.filter((tier) => !tier.positional);
  if (!el.tierMini.children.length) {
    el.tierMini.replaceChildren(
      ...bands.map((tier) => {
        const seg = node("span", "tier-mini-seg");
        seg.style.setProperty("--seg", tier.color);
        seg.title = `${tier.name} · ${tier.note}`;
        seg.dataset.tier = tier.name;
        return seg;
      }),
    );
  }

  const ranked = rankProfiles(state.profiles);
  const leader = ranked[0];
  const current = leader ? tierForProfile(leader, ranked, state.profiles.length) : null;
  for (const seg of el.tierMini.children) {
    seg.classList.toggle("is-current", !!current && seg.dataset.tier === current.name);
  }
}

/* -------------------------------------------------------------------------- */
/* Ladder                                                                     */
/* -------------------------------------------------------------------------- */

function renderLadder() {
  if (ladderFilter !== "all" && !TIERS.some((tier) => tier.name === ladderFilter)) {
    ladderFilter = "all";
  }

  const ranked = rankProfiles(state.profiles);
  const total = state.profiles.length;
  const top = highestGrade();
  const tierOf = new Map();
  for (const profile of ranked) {
    tierOf.set(profile.id, tierForElo(profile.elo, { rank: profile.rank, total }));
  }

  el.ladderCount.textContent = String(total);
  el.ladderTopGrade.textContent = top == null ? "—" : top.toFixed(1);
  el.ladderPositional.textContent = total >= 20 ? "OPEN" : "LOCKED";
  el.ladderPositional.title =
    total >= 20
      ? "Positional bands are certifiable. Adam needs 20 profiles; Slayer needs 100."
      : "Positional bands unlock when the local ladder reaches 20 profiles (Adam) or 100 (Slayer).";

  const filters = [
    { key: "all", label: "ALL", full: "All fighters", color: "var(--bone)", count: total, locked: false },
    ...TIERS.map((tier) => {
      const count = ranked.filter((profile) => tierOf.get(profile.id).name === tier.name).length;
      const needed = tier.name === "Slayer" ? 100 : 20;
      const locked = !!tier.positional && total < needed;
      return {
        key: tier.name,
        label: tier.short,
        full: tier.name,
        color: tier.color,
        count,
        locked,
        note: tier.positional
          ? locked
            ? `Locked — needs ${needed} local profiles`
            : tier.note
          : tier.note,
      };
    }),
  ];

  el.tierRail.replaceChildren(
    ...filters.map((filter, index) => {
      const button = node("button", "tier-tab");
      button.type = "button";
      button.style.setProperty("--step", `${Math.min(index * 3, 24)}px`);
      button.classList.toggle("is-active", ladderFilter === filter.key);
      button.classList.toggle("is-locked", filter.locked);
      button.disabled = filter.locked;
      button.setAttribute("aria-pressed", String(ladderFilter === filter.key));
      button.title = filter.note || `${filter.full} — ${filter.count} in band`;

      const dot = node("span", "tier-dot");
      dot.style.setProperty("--tier", filter.color);
      const label = node("span", "", filter.label);
      const meta = node("small", "", filter.locked ? "LOCK" : String(filter.count));
      button.append(dot, label, meta);
      button.addEventListener("click", () => {
        if (filter.locked) return;
        ladderFilter = filter.key;
        Audio.click();
        renderLadder();
      });
      return button;
    }),
  );

  const active = filters.find((filter) => filter.key === ladderFilter) || filters[0];
  el.ladderFilterLabel.textContent =
    ladderFilter === "all"
      ? `ALL FIGHTERS · ${total}`
      : `${active.full.toUpperCase()} · ${active.count} IN BAND`;

  const rows = ranked.filter(
    (profile) => ladderFilter === "all" || tierOf.get(profile.id).name === ladderFilter,
  );

  if (!rows.length) {
    el.ladderList.replaceChildren(node("div", "ladder-empty", "NO FIGHTERS IN THIS BAND — YET"));
    return;
  }

  el.ladderList.replaceChildren(
    ...rows.map((profile) => {
      const tier = tierOf.get(profile.id);
      const slot = state.slots.a === profile.id ? "a" : state.slots.b === profile.id ? "b" : null;
      const row = node("div", `ladder-row${profile.rank === 1 ? " is-top" : ""}`);
      row.setAttribute("role", "row");

      const rank = node("span", "ladder-rank", pad(profile.rank, 2));
      rank.setAttribute("role", "cell");

      const fighter = node("span", "ladder-fighter");
      fighter.setAttribute("role", "cell");
      const name = node("span", "ladder-name", profile.name);
      name.title = profile.name;
      fighter.append(name);
      if (slot) {
        fighter.append(node("span", `slot-chip${slot === "b" ? " b" : ""}`, slot === "a" ? "P1" : "P2"));
      }

      const tierEl = node("span", "ladder-tier", tier.short);
      tierEl.style.setProperty("--tier", tier.color);
      tierEl.title = `${tier.name} — ${tier.note}`;
      tierEl.setAttribute("role", "cell");

      const elo = node("span", "ladder-elo", String(Math.round(profile.elo)));
      elo.setAttribute("role", "cell");

      const record = node(
        "span",
        "ladder-rec",
        `${profile.wins}–${profile.losses}–${profile.draws}`,
      );
      record.setAttribute("role", "cell");

      const streakValue = Number(profile.streak) || 0;
      const streak = node(
        "span",
        `ladder-streak${streakValue > 0 ? " is-hot" : ""}`,
        streakValue > 0 ? `+${streakValue}` : streakValue < 0 ? `−${Math.abs(streakValue)}` : "—",
      );
      streak.setAttribute("role", "cell");

      const last = node(
        "span",
        "ladder-last",
        profile.lastResult && profile.lastAt
          ? `${profile.lastResult} · ${shortAge(profile.lastAt)}`
          : "—",
      );
      last.setAttribute("role", "cell");

      row.append(rank, fighter, tierEl, elo, record, streak, last);
      return row;
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Ledger                                                                     */
/* -------------------------------------------------------------------------- */

function renderLedger() {
  const ordered = [...state.history].sort(
    (a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0),
  );
  const count = ordered.length;
  // A "too close to call" draw can carry a sizeable nominal gap; it is not a mog.
  const mogs = ordered.filter((entry) => entry.winner !== "draw");
  const biggest = mogs.length ? Math.max(...mogs.map((entry) => Number(entry.margin) || 0)) : null;
  const latest = ordered[0];

  el.ledgerCount.textContent = String(count);
  el.ledgerBiggest.textContent = biggest == null ? "—" : `${biggest.toFixed(1)} PSL`;
  el.ledgerLatest.textContent = latest ? relativeTime(latest.at) : "—";
  el.clearLedgerBtn.disabled = count === 0;
  el.ledgerEmpty.hidden = count > 0;
  el.ledgerList.hidden = count === 0;
  if (!count) {
    el.ledgerList.replaceChildren();
    return;
  }

  el.ledgerList.replaceChildren(
    ...ordered.map((entry) => {
      const details = document.createElement("details");
      details.className = "ledger-row";

      const summary = document.createElement("summary");
      const date = node("span", "ledger-date", formatDate(entry.at));

      const match = node("span", "ledger-match");
      const nameA = node("span", "", entry.a.name);
      nameA.title = entry.a.name;
      const versus = node("span", "versus", "VS");
      const nameB = node("span", "", entry.b.name);
      nameB.title = entry.b.name;
      match.append(nameA, versus, nameB);

      const score = node("span", "ledger-score", `${entry.a.psl.toFixed(1)} — ${entry.b.psl.toFixed(1)}`);

      const call = entryCall(entry);
      const sure = confidenceLabel(entry.confidence);
      const verdict = node(
        "span",
        `ledger-verdict${entry.winner === "a" ? " is-a" : entry.winner === "b" ? " is-b" : ""}`,
        call === "noise" ? "NO CALL" : call === "even" ? "DRAW" : entry.winner === "a" ? "P1 MOGS" : "P2 MOGS",
      );
      verdict.title =
        call === "noise"
          ? `Draw — a ${entry.margin.toFixed(1)} PSL lead inside scan noise${sure ? ` (${sure} confidence)` : ""}`
          : call === "even"
            ? `Draw — inside the ${DRAW_BAND} PSL band`
            : `${entry[entry.winner].name} mogs by ${entry.margin.toFixed(1)} PSL${sure ? ` · ${sure} confidence` : ""}`;

      const delta = node(
        "span",
        "ledger-delta",
        `${deltaLabel(entry.a.delta)} / ${deltaLabel(entry.b.delta)}`,
      );
      delta.title = "Elo change — Player 1 / Player 2";

      summary.append(date, match, score, verdict, delta);
      details.append(summary);

      const body = node("div", "ledger-body");
      for (const slot of ["a", "b"]) {
        const side = entry[slot];
        const sideEl = node("div", "ledger-side");
        const head = node("div", "ledger-side-head");
        head.append(
          node("span", "", `${slot === "a" ? "P1" : "P2"} · ${side.name}`),
          node("b", "", `ELO ${side.eloBefore} → ${side.eloAfter}`),
        );
        const grades = node("div", "ledger-subgrades");
        for (const key of METRIC_KEYS) {
          const grade = node("span", "", METRIC_META[key].label);
          grade.append(node("b", "", fmtGrade(side.metrics[key])));
          grades.append(grade);
        }
        sideEl.append(head, grades);
        body.append(sideEl);
      }

      const avg = Math.round((entry.a.stability + entry.b.stability) / 2);
      const meta = node(
        "div",
        "ledger-meta",
        `MARGIN ${entry.margin.toFixed(1)} PSL${sure ? ` · CALL ${sure}` : ""} · ${entry.samples.a} × ${entry.samples.b} FRAMES · STABILITY ${avg} · ${entry.demo ? "DEMO" : "ON-DEVICE"}`,
      );
      body.append(meta);
      details.append(body);

      const item = document.createElement("li");
      item.append(details);
      return item;
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Arena chrome                                                               */
/* -------------------------------------------------------------------------- */

function setFeedStatus(kind, text) {
  el.feedStatus.textContent = text;
  el.feedLed.classList.remove("is-live", "is-warn", "is-error");
  if (kind === "live" || kind === "demo") el.feedLed.classList.add("is-live");
  else if (kind === "warn") el.feedLed.classList.add("is-warn");
  else if (kind === "error") el.feedLed.classList.add("is-error");
}

function setBadge(text, kind) {
  el.feedBadge.textContent = text;
  el.feedBadge.classList.remove("is-live", "is-demo");
  if (kind === "live") el.feedBadge.classList.add("is-live");
  else if (kind === "demo") el.feedBadge.classList.add("is-demo");
}

function refreshBadge() {
  if (phase === "idle" || phase === "error") {
    setBadge("OFFLINE", "");
    return;
  }
  if (phase === "loading") {
    setBadge("LOADING", "");
    return;
  }
  if (phase === "countdown" || phase === "scanning") {
    setBadge(isDemo ? "DEMO SCAN" : "SCANNING", isDemo ? "demo" : "live");
    return;
  }
  setBadge(isDemo ? "DEMO" : "LIVE", isDemo ? "demo" : "live");
}

function setFeedFrameState(value) {
  el.feedFrame.dataset.state = value;
}

function setFairness(nextState, title, note, code) {
  if (el.fairness.dataset.state !== nextState) el.fairness.dataset.state = nextState;
  if (el.fairTitle.textContent !== title) el.fairTitle.textContent = title;
  if (el.fairNote.textContent !== note) el.fairNote.textContent = note;
  if (el.fairCode.textContent !== code) el.fairCode.textContent = code;
}

function setFighterState(slot, text, ledClass) {
  const led = slot === "a" ? el.ledA : el.ledB;
  const label = slot === "a" ? el.stateA : el.stateB;
  if (label.textContent !== text) label.textContent = text;
  led.classList.remove("is-live", "is-warn", "is-error");
  if (ledClass) led.classList.add(ledClass);
}

function showIdle(show, { kicker, copy } = {}) {
  el.feedIdle.hidden = !show;
  if (!show) return;
  if (idleKicker) idleKicker.textContent = kicker || "CAMERA OFFLINE";
  if (idleCopy) {
    idleCopy.textContent =
      copy || (mode === "solo" ? "Fill the brackets with your face. One subject, one score." : idleCopyDefault);
  }
}

function showLoading(show, message) {
  el.feedLoading.hidden = !show;
  if (show && message) el.loadingText.textContent = message;
}

function updatePrimarySolo() {
  const busy = phase === "loading" || phase === "countdown" || phase === "scanning";
  let action = "arm";
  let label = "Arm camera to score";
  let disabled = false;

  if (phase === "loading") {
    label = "Loading vision…";
    disabled = true;
  } else if (phase === "countdown") {
    label = "Hold the frame…";
    disabled = true;
  } else if (phase === "scanning") {
    label = "Scoring your face…";
    disabled = true;
  } else if (phase === "error") {
    label = "Retry the camera";
  } else if (phase === "result") {
    label = "Score certified";
    disabled = true;
  } else if (!engine?.source) {
    label = "Arm camera to score";
    action = "arm";
  } else {
    const count = latestFaces?.count || 0;
    if (count === 0) {
      label = "Show your face";
      disabled = true;
    } else if (count > 1) {
      label = "One face only";
      disabled = true;
    } else if (!latestFaces?.soloFair?.ok) {
      label = "Center your face";
      disabled = true;
    } else if (!latestFaces?.poseOk) {
      label = poseButtonLabel(latestFaces?.poseIssue);
      disabled = true;
    } else {
      label = "Score my face";
      action = "scan";
    }
  }

  el.primaryText.textContent = label;
  el.primaryBtn.disabled = disabled;
  el.primaryBtn.dataset.action = action;
  el.primaryBtn.setAttribute("aria-busy", String(phase === "scanning"));

  el.swapBtn.disabled = busy || mode === "solo";
  el.swapBtn.style.opacity = busy || mode === "solo" ? "0.55" : "";
  el.nameA.readOnly = busy;
  el.nameB.readOnly = busy;
}

function updatePrimary() {
  if (mode === "solo") {
    updatePrimarySolo();
    return;
  }
  const busy = phase === "loading" || phase === "countdown" || phase === "scanning";
  let action = "arm";
  let label = "Arm camera to scan";
  let disabled = false;

  if (phase === "loading") {
    label = "Loading vision…";
    disabled = true;
  } else if (phase === "countdown") {
    label = "Hold the frame…";
    disabled = true;
  } else if (phase === "scanning") {
    label = "Scanning the frame…";
    disabled = true;
  } else if (phase === "error") {
    label = "Retry the camera";
  } else if (phase === "result") {
    label = "Result certified";
    disabled = true;
  } else if (!engine?.source) {
    label = "Arm camera to scan";
    action = "arm";
  } else {
    const count = latestFaces?.count || 0;
    const fair = latestFaces?.fair;
    if (count < 2) {
      label = count === 0 ? "Show two faces" : "One face in frame";
      disabled = true;
    } else if (!fair?.ok) {
      label = "Match the distance";
      disabled = true;
    } else if (!latestFaces?.poseOk) {
      label = poseButtonLabel(latestFaces?.poseIssue);
      disabled = true;
    } else {
      label = "Scan the frame";
      action = "scan";
    }
  }

  el.primaryText.textContent = label;
  el.primaryBtn.disabled = disabled;
  el.primaryBtn.dataset.action = action;
  el.primaryBtn.setAttribute("aria-busy", String(phase === "scanning"));

  el.swapBtn.disabled = busy;
  el.swapBtn.style.opacity = busy ? "0.55" : "";
  el.nameA.readOnly = busy;
  el.nameB.readOnly = busy;
}

function updateSoundUI() {
  const on = !!state.settings.sound;
  el.soundBtn.setAttribute("aria-pressed", String(on));
  el.soundBtn.setAttribute("aria-label", on ? "Mute sound" : "Enable sound");
  const use = el.soundBtn.querySelector("use");
  if (use) use.setAttribute("href", on ? "#i-sound-on" : "#i-sound-off");
}

function setButtonLabel(button, label, icon) {
  if (!button) return;
  const use = button.querySelector("use");
  if (use) use.setAttribute("href", icon);
  for (const child of [...button.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) button.removeChild(child);
  }
  button.appendChild(document.createTextNode(label));
}

function updateModeButtons() {
  const demoActive = isDemo && !!engine?.source;
  const label = demoActive ? "Live camera" : "Demo";
  const icon = demoActive ? "#i-camera" : "#i-bolt";
  setButtonLabel(el.feedDemoBtn, label, icon);
  setButtonLabel(el.sheetDemoBtn, label, icon);
  el.feedDemoBtn.setAttribute("aria-pressed", String(demoActive));
  el.sheetDemoBtn.setAttribute("aria-pressed", String(demoActive));
}

function updateModeToggle() {
  el.modeDuoBtn.classList.toggle("is-active", mode === "duo");
  el.modeSoloBtn.classList.toggle("is-active", mode === "solo");
  el.modeDuoBtn.setAttribute("aria-pressed", String(mode === "duo"));
  el.modeSoloBtn.setAttribute("aria-pressed", String(mode === "solo"));
  el.modeHint.textContent =
    mode === "solo"
      ? "One face, one score. The camera grades you, the ladder stays out of it."
      : "Two faces in one frame. One of you gets mogged.";
  if (el.sheetNoteText) {
    el.sheetNoteText.textContent =
      mode === "solo"
        ? "Your face is scored on this device. No upload, no recording, no account."
        : "Both faces are scored on this device. No upload, no recording, no account.";
  }
  if (el.codeA) el.codeA.textContent = mode === "solo" ? "YOU" : "P1";
}

function renderSoloVisibility() {
  el.soloResult.hidden = !(mode === "solo" && currentSolo);
}

function setMode(next) {
  if (next !== "solo" && next !== "duo") return;
  const changed = mode !== next;
  mode = next;
  el.viewArena.dataset.mode = next;
  updateModeToggle();
  if (!changed) return;

  if (phase === "countdown" || phase === "scanning") {
    battleToken += 1;
    engine?.cancelScan?.();
    cancelBattleUI();
    phase = engine?.source ? "ready" : "idle";
  }
  if (phase === "result") {
    phase = engine?.source ? "ready" : "idle";
    if (!engine?.source) showIdle(true);
  }

  renderFighters();
  if (engine?.source && phase === "ready") {
    renderFrameReadout();
  } else if (!engine?.source && phase === "idle") {
    showIdle(true);
  }
  updatePrimary();
  renderSoloVisibility();
  Audio.click();

  // The bundled demo frame differs per mode (one subject vs two), so re-arm it.
  if (isDemo && engine?.source && phase === "ready") {
    armDemo({ auto: false });
  }
}

function resetScanUI() {
  el.scanPercent.textContent = "000%";
  el.scanBar.setAttribute("aria-valuenow", "0");
  if (el.scanBar.firstElementChild) el.scanBar.firstElementChild.style.width = "0%";
  el.scanNote.textContent = "KEEP STILL · HOLD THE FRAME";
  el.scanSamples.textContent = "S1 00 · S2 00";
}

/* -------------------------------------------------------------------------- */
/* Engine lifecycle                                                           */
/* -------------------------------------------------------------------------- */

function cameraErrorMessage(error) {
  const name = error?.name || "";
  if (!window.isSecureContext) {
    return "The camera needs localhost or HTTPS. Start the local server, then open http://localhost:5173.";
  }
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Camera permission was denied. Allow camera access in the address bar, then retry.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No camera was found. Plug one in, or use the demo frame.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "The camera is busy in another app. Close it there, then retry.";
  }
  if (name === "OverconstrainedError") {
    return "The camera could not satisfy the requested resolution. Retry or use the demo frame.";
  }
  return error?.message || "The feed could not start. Try the demo frame.";
}

function getEngine() {
  if (!engine) {
    engine = new FaceEngine({
      canvas: el.stageCanvas,
      video: el.camera,
      onFaces: handleFaces,
      onStatus: handleEngineStatus,
      onError: handleEngineError,
    });
    engine.setMirror(state.settings.mirror);
    engine.setGrid(state.settings.grid);
    updateEngineLabels();
  }
  return engine;
}

function handleEngineStatus({ message }) {
  if (phase === "loading" && message) el.loadingText.textContent = message;
}

function handleEngineError(error) {
  console.error("OMOGGLE face engine:", error);
  const now = performance.now();
  if (now - lastEngineErrorAt < 5000) return;
  lastEngineErrorAt = now;
  toast("Tracking error — hold the frame and try again.", true);
}

function updateEngineLabels() {
  if (!engine) return;
  engine.setLabels({ a: displayName("a"), b: displayName("b") });
}

async function armCamera() {
  if (phase === "loading" || phase === "countdown" || phase === "scanning") return;
  const token = ++armToken;
  isDemo = false;
  phase = "loading";
  latestFaces = emptyFaces();
  updateModeButtons();
  showIdle(false);
  showLoading(true, "LOADING VISION RUNTIME");
  setFeedFrameState("loading");
  setFeedStatus("none", "LOADING");
  setFairness("idle", "LOADING VISION", "Preparing the on-device model and camera.", "—");
  setFighterState("a", "LOADING", "");
  setFighterState("b", "LOADING", "");
  resetScanUI();
  el.scanHud.hidden = true;
  el.countdown.hidden = true;
  refreshBadge();
  updatePrimary();
  Audio.click();

  const eng = getEngine();
  updateEngineLabels();

  try {
    await Promise.all([
      eng.init(({ message }) => {
        if (token === armToken && message) el.loadingText.textContent = message;
      }),
      eng.startCamera(),
    ]);
    if (token !== armToken) return;

    phase = "ready";
    showLoading(false);
    showIdle(false);
    setFeedFrameState("live");
    latestFaces = emptyFaces();
    latestFaces.demo = false;
    renderFrameReadout();
    updateModeButtons();
    updatePrimary();
    Audio.lock();
    toast(mode === "solo" ? "Camera armed. Center your face in the brackets." : "Camera armed. Stand shoulder to shoulder.");
  } catch (error) {
    if (token !== armToken) return;
    eng.stop();
    const message = cameraErrorMessage(error);
    phase = "error";
    showLoading(false);
    showIdle(true, { kicker: "CAMERA UNAVAILABLE", copy: message });
    setFeedFrameState("idle");
    setFeedStatus("error", "NO FEED");
    refreshBadge();
    setFairness("error", "CAMERA UNAVAILABLE", message, "ERR");
    setFighterState("a", "NO FEED", "is-warn");
    setFighterState("b", "NO FEED", "is-warn");
    el.feedHint.textContent = "Camera blocked · demo frame still available";
    updateModeButtons();
    updatePrimary();
    toast(message, true);
    Audio.error();
  }
}

async function armDemo({ auto = false } = {}) {
  if (phase === "loading" || phase === "countdown" || phase === "scanning") return;
  const token = ++armToken;
  isDemo = true;
  phase = "loading";
  latestFaces = emptyFaces();
  latestFaces.demo = true;
  updateModeButtons();
  showIdle(false);
  showLoading(true, "PREPARING DEMO FRAME");
  setFeedFrameState("loading");
  setFeedStatus("none", "LOADING");
  setFairness(
    "idle",
    "LOADING DEMO",
    mode === "solo" ? "Bundled synthetic subject. No camera needed." : "Bundled synthetic subjects. No camera needed.",
    "—",
  );
  setFighterState("a", "LOADING", "");
  setFighterState("b", "LOADING", "");
  resetScanUI();
  el.scanHud.hidden = true;
  el.countdown.hidden = true;
  refreshBadge();
  updatePrimary();
  Audio.click();

  const eng = getEngine();
  updateEngineLabels();

  try {
    await Promise.all([
      eng.init(({ message }) => {
        if (token === armToken && message) el.loadingText.textContent = message;
      }),
      eng.startDemo(mode === "solo" ? SOLO_DEMO_URL : undefined),
    ]);
    if (token !== armToken) return;

    phase = "ready";
    showLoading(false);
    showIdle(false);
    setFeedFrameState("live");
    latestFaces = emptyFaces();
    latestFaces.demo = true;
    renderFrameReadout();
    updateModeButtons();
    updatePrimary();
    Audio.lock();
    toast(
      mode === "solo"
        ? "Demo subject armed — one synthetic face, real scoring."
        : "Demo frame armed — two synthetic subjects, real scoring.",
    );

    if (auto) {
      setTimeout(() => {
        if (token === armToken && phase === "ready" && isDemo) beginBattle();
      }, 900);
    }
  } catch (error) {
    if (token !== armToken) return;
    eng.stop();
    const message = error?.message || "The demo frame could not load. Check the bundled asset and retry.";
    phase = "error";
    showLoading(false);
    showIdle(true, { kicker: "DEMO UNAVAILABLE", copy: message });
    setFeedFrameState("idle");
    setFeedStatus("error", "NO FEED");
    refreshBadge();
    setFairness("error", "DEMO UNAVAILABLE", message, "ERR");
    setFighterState("a", "NO FEED", "is-warn");
    setFighterState("b", "NO FEED", "is-warn");
    updateModeButtons();
    updatePrimary();
    toast(message, true);
    Audio.error();
  }
}

/* -------------------------------------------------------------------------- */
/* Live frame readout                                                         */
/* -------------------------------------------------------------------------- */

function handleFaces(evt) {
  latestFaces = evt;
  const demo = !!evt.demo;
  if (demo !== isDemo) {
    isDemo = demo;
    updateModeButtons();
  }
  if (phase === "countdown" || phase === "scanning" || phase === "result") return;
  if (phase !== "ready") return;
  renderFrameReadout();
  updatePrimary();
}

function renderSoloFrameReadout() {
  if (phase !== "ready") return;
  const evt = latestFaces || emptyFaces();
  const count = evt.count || 0;
  const fair = evt.soloFair || { ok: false, reason: "NO FACE DETECTED" };

  setFeedFrameState("live");
  refreshBadge();
  setFeedStatus(isDemo ? "demo" : "live", isDemo ? "DEMO" : "LIVE");

  if (count === 1 && fair.ok && evt.poseOk) {
    setFairness(
      "ok",
      "FACE LOCKED",
      isDemo ? "Demo subject is centered. Score when ready." : "Centered and close enough. Score when ready.",
      "1/1",
    );
    setFighterState("a", "LOCKED", "is-live");
    el.feedHint.textContent = isDemo ? "Demo subject locked · score when ready" : "Face locked · score when ready";
  } else if (count === 1 && fair.ok && !evt.poseOk) {
    const pose = poseHint(evt.poseIssue);
    setFairness("warn", pose.title, pose.copy, "1/1");
    setFighterState("a", pose.chip, "is-warn");
    el.feedHint.textContent = pose.hint;
  } else if (count > 1) {
    setFairness("warn", "ONE FACE ONLY", fair.reason || "Solo scoring grades one face at a time.", `${count}/1`);
    setFighterState("a", "IN FRAME", "is-warn");
    el.feedHint.textContent = "One face only for solo scoring";
  } else if (count === 1) {
    setFairness("warn", "ADJUST THE FRAME", fair.reason || "Center your face in the brackets.", "1/1");
    setFighterState("a", "ADJUST", "is-warn");
    el.feedHint.textContent = fair.reason || "Adjust the frame";
  } else {
    setFairness(
      "warn",
      "NO FACE DETECTED",
      isDemo ? "The demo subject should appear in a moment." : "Face the camera and fill the brackets.",
      "0/1",
    );
    setFighterState("a", "MISSING", "is-warn");
    el.feedHint.textContent = "No face detected";
  }
}

function renderFrameReadout() {
  if (phase !== "ready") return;
  if (mode === "solo") {
    renderSoloFrameReadout();
    return;
  }
  const evt = latestFaces || emptyFaces();
  const count = evt.count || 0;
  const fair = evt.fair || { ok: false, reason: "NO FACES DETECTED" };
  const faces = Array.isArray(evt.faces) ? evt.faces : [];

  setFeedFrameState("live");
  refreshBadge();
  setFeedStatus(isDemo ? "demo" : "live", isDemo ? "DEMO" : "LIVE");

  if (count === 2 && fair.ok && evt.poseOk) {
    setFairness(
      "ok",
      "FRAME IS FAIR",
      isDemo
        ? "Demo subjects are distance-matched. Scan when ready."
        : "Distance matched. Both faces are locked. Scan when ready.",
      "2/2",
    );
    setFighterState("a", "LOCKED", "is-live");
    setFighterState("b", "LOCKED", "is-live");
    el.feedHint.textContent = isDemo ? "Demo frame · two faces locked" : "Both faces locked · scan when ready";
  } else if (count === 2 && fair.ok && !evt.poseOk) {
    const offender = faces.find((f) => !f.poseOk);
    const pose = poseHint(offender?.poseIssue || evt.poseIssue);
    setFairness("warn", pose.title, `${offender ? displayName(offender.slot) : "One subject"} — ${pose.copy}`, "2/2");
    for (const slot of ["a", "b"]) {
      const face = faces.find((f) => f.slot === slot);
      setFighterState(slot, face?.poseOk ? "LOCKED" : poseHint(face?.poseIssue).chip, face?.poseOk ? "is-live" : "is-warn");
    }
    el.feedHint.textContent = pose.hint;
  } else if (count === 2) {
    setFairness("warn", "ADJUST THE FRAME", fair.reason || "Match both faces to the same distance.", "2/2");
    setFighterState("a", "ADJUST", "is-warn");
    setFighterState("b", "ADJUST", "is-warn");
    el.feedHint.textContent = fair.reason || "Adjust the frame";
  } else if (count === 1) {
    setFairness(
      "warn",
      "ONE FACE IN FRAME",
      "Step back so both subjects are visible in the same shot.",
      "1/2",
    );
    const present = faces[0]?.slot || "a";
    setFighterState("a", present === "a" ? "IN FRAME" : "MISSING", "is-warn");
    setFighterState("b", present === "b" ? "IN FRAME" : "MISSING", "is-warn");
    el.feedHint.textContent = "One face detected · need two";
  } else {
    setFairness(
      "warn",
      "NO FACES DETECTED",
      "Face the camera, shoulder to shoulder. The demo frame is always available.",
      "0/2",
    );
    setFighterState("a", "MISSING", "is-warn");
    setFighterState("b", "MISSING", "is-warn");
    el.feedHint.textContent = "No faces detected";
  }
}

/* -------------------------------------------------------------------------- */
/* Scan                                                                       */
/* -------------------------------------------------------------------------- */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cancelBattleUI() {
  el.countdown.hidden = true;
  el.scanHud.hidden = true;
  resetScanUI();
}

function frameReady() {
  if (mode === "solo") return latestFaces?.count === 1 && !!latestFaces?.soloFair?.ok && !!latestFaces?.poseOk;
  return latestFaces?.count === 2 && !!latestFaces?.fair?.ok && !!latestFaces?.poseOk;
}

function frameLostMessage() {
  return mode === "solo" ? "Your face must stay in frame through the countdown." : "Both faces must stay in frame through the countdown.";
}

async function beginBattle() {
  if (phase !== "ready" || !engine?.source) return;
  if (!frameReady()) {
    toast(mode === "solo" ? "Center your face in the frame first." : "Both faces need to be locked before the scan.", true);
    return;
  }

  const token = ++battleToken;
  phase = "countdown";
  el.scanHud.hidden = true;
  resetScanUI();
  el.countdown.hidden = false;
  setFeedFrameState("scanning");
  refreshBadge();
  updatePrimary();
  setFeedStatus(isDemo ? "demo" : "live", isDemo ? "DEMO" : "LIVE");
  showIdle(false);
  showLoading(false);
  Audio.lock();

  try {
    for (const step of [3, 2, 1]) {
      if (token !== battleToken) return;
      if (!frameReady()) {
        throw new Error(frameLostMessage());
      }
      el.countdown.hidden = false;
      el.countNum.textContent = String(step);
      el.countNum.classList.remove("is-go");
      restartAnimation(el.countNum);
      el.countSub.textContent =
        mode === "solo"
          ? step === 3
            ? "YOUR FACE · EYES UP"
            : step === 2
              ? "KEEP STILL · CENTERED"
              : "LOCKED · SCAN STARTS NOW"
          : step === 3
            ? "BOTH FACES · EYES UP"
            : step === 2
              ? "KEEP STILL · SAME DISTANCE"
              : "LOCKED · SCAN STARTS NOW";
      setFairness(
        "ok",
        "HOLD THE FRAME",
        mode === "solo" ? "Keep your face inside the brackets." : "Keep both faces inside the brackets.",
        String(step),
      );
      setFighterState("a", `HOLD ${step}`, "is-live");
      if (mode === "duo") setFighterState("b", `HOLD ${step}`, "is-live");
      Audio.tick();
      await sleep(COUNTDOWN_STEP);
    }

    if (token !== battleToken) return;
    if (!frameReady()) {
      throw new Error(frameLostMessage());
    }

    el.countNum.textContent = "GO";
    el.countNum.classList.add("is-go");
    restartAnimation(el.countNum);
    el.countSub.textContent = "SCANNING";
    Audio.go();
    await sleep(480);
    if (token !== battleToken) return;

    el.countdown.hidden = true;
    phase = "scanning";
    resetScanUI();
    el.scanHud.hidden = false;
    setFeedFrameState("scanning");
    refreshBadge();
    updatePrimary();
    setFairness(
      "ok",
      "SCAN IN PROGRESS",
      mode === "solo" ? "Hold still. Your face is sampled frame by frame." : "Hold still. Both faces are sampled together.",
      mode === "solo" ? "1/1" : "2/2",
    );
    Audio.scanStart();

    const result =
      mode === "solo"
        ? await engine.scanSolo({
            duration: SCAN_DURATION,
            minSamples: SCAN_MIN_SAMPLES,
            onProgress: handleSoloScanProgress,
            onLive: handleSoloScanLive,
          })
        : await engine.scan({
            duration: SCAN_DURATION,
            minSamples: SCAN_MIN_SAMPLES,
            onProgress: handleScanProgress,
            onLive: handleScanLive,
          });
    if (token !== battleToken) return;
    if (mode === "solo") finishSolo(result, token);
    else finishBattle(result, token);
  } catch (error) {
    if (token !== battleToken) return;
    cancelBattleUI();
    phase = engine?.source ? "ready" : "idle";
    setFeedFrameState(engine?.source ? "live" : "idle");
    refreshBadge();
    if (engine?.source) {
      renderFrameReadout();
    } else {
      showIdle(true);
      setFeedStatus("error", "NO FEED");
      setFairness("error", "SCAN ABORTED", "The feed was lost before the scan finished.", "ERR");
    }
    updatePrimary();
    toast(error?.message || "The scan failed. Hold the frame and run it back.", true);
    Audio.error();
  }
}

function handleScanProgress({ progress, sampleA = 0, sampleB = 0, lostFrames = 0 } = {}) {
  if (phase !== "scanning") return;
  const pct = Math.round(Math.max(0, Math.min(1, Number(progress) || 0)) * 100);
  el.scanPercent.textContent = `${pad(pct, 3)}%`;
  el.scanBar.setAttribute("aria-valuenow", String(pct));
  if (el.scanBar.firstElementChild) el.scanBar.firstElementChild.style.width = `${pct}%`;
  el.scanNote.textContent =
    lostFrames > 2 ? "HOLD STILL · BOTH FACES IN FRAME" : "KEEP STILL · HOLD THE FRAME";
  el.scanSamples.textContent = `S1 ${pad(sampleA, 2)} · S2 ${pad(sampleB, 2)}`;
}

function handleScanLive({ liveA = null, liveB = null } = {}) {
  if (phase !== "scanning") return;
  setFighterState("a", `SCANNING ${liveA == null ? "—" : liveA.toFixed(1)}`, "is-live");
  setFighterState("b", `SCANNING ${liveB == null ? "—" : liveB.toFixed(1)}`, "is-live");
}

function handleSoloScanProgress({ progress, sampleSolo = 0, lostFrames = 0 } = {}) {
  if (phase !== "scanning") return;
  const pct = Math.round(Math.max(0, Math.min(1, Number(progress) || 0)) * 100);
  el.scanPercent.textContent = `${pad(pct, 3)}%`;
  el.scanBar.setAttribute("aria-valuenow", String(pct));
  if (el.scanBar.firstElementChild) el.scanBar.firstElementChild.style.width = `${pct}%`;
  el.scanNote.textContent = lostFrames > 2 ? "HOLD STILL · KEEP YOUR FACE IN FRAME" : "KEEP STILL · HOLD THE FRAME";
  el.scanSamples.textContent = `${pad(sampleSolo, 2)} SAMPLES`;
}

function handleSoloScanLive({ liveSolo = null } = {}) {
  if (phase !== "scanning") return;
  setFighterState("a", `SCORING ${liveSolo == null ? "—" : liveSolo.toFixed(1)}`, "is-live");
}

/* -------------------------------------------------------------------------- */
/* Result construction                                                        */
/* -------------------------------------------------------------------------- */

function applyOutcome(profile, result, at, newElo) {
  profile.elo = Math.round(newElo);
  if (result === "W") profile.wins += 1;
  else if (result === "L") profile.losses += 1;
  else profile.draws += 1;
  profile.duels = (profile.duels || 0) + 1;
  profile.streak =
    result === "W" ? Math.max(1, (profile.streak || 0) + 1) : result === "L" ? Math.min(-1, (profile.streak || 0) - 1) : 0;
  profile.lastResult = result;
  profile.lastAt = at;
}

function makeSide(score, profile, eloBefore, eloAfter, delta, tierBefore, tierAfter, stability, samples) {
  return {
    profileId: profile.id,
    name: profile.name,
    psl: round1(score.psl),
    raw: round1(score.raw),
    scale: PSL_CURVE_VERSION,
    metrics: {
      symmetry: round1(score.symmetry),
      jaw: round1(score.jaw),
      eyes: round1(score.eyes),
      harmony: round1(score.harmony),
    },
    eloBefore: Math.round(eloBefore),
    eloAfter: Math.round(eloAfter),
    delta: Math.round(delta),
    tier: tierAfter.short,
    tierName: tierAfter.name,
    tierColor: tierAfter.color,
    tierBefore: tierBefore.short,
    stability: Math.round(stability),
    samples: Math.round(samples),
    dominantKey: score.dominant?.key || "symmetry",
    dominantLabel: score.dominant?.label || METRIC_META.symmetry.ideal,
    flawKey: score.flaw?.key || "symmetry",
    flawLabel: score.flaw?.label || METRIC_META.symmetry.flaw,
  };
}

function finishBattle(result, token) {
  if (token !== battleToken) return;
  if (!result?.a || !result?.b) {
    throw new Error("The scan did not return two grades. Hold the frame and run it back.");
  }

  phase = "result";
  el.scanHud.hidden = true;
  el.countdown.hidden = true;
  el.scanPercent.textContent = "100%";
  el.scanBar.setAttribute("aria-valuenow", "100");
  if (el.scanBar.firstElementChild) el.scanBar.firstElementChild.style.width = "100%";

  const demo = isDemo || result.source === "demo";
  // The judge compares the displayed grades and refuses to certify a lead
  // that does not survive resampling the scan's own frames.
  const verdict =
    judgeDuel(result.frames?.a || [], result.frames?.b || []) || marginOnlyVerdict(result.a.psl, result.b.psl);
  const { winner, margin } = verdict;
  const scoreA = winner === "draw" ? 0.5 : winner === "a" ? 1 : 0;

  const aP = profileFor("a");
  const bP = profileFor("b");
  const eloA0 = Math.round(aP.elo);
  const eloB0 = Math.round(bP.elo);
  const { deltaA } = eloDelta(eloA0, eloB0, scoreA, {
    margin: winner === "draw" ? 0 : margin,
  });
  const deltaB = -deltaA;
  const eloA1 = eloA0 + deltaA;
  const eloB1 = eloB0 + deltaB;

  const total = state.profiles.length;
  const rankedBefore = rankProfiles(state.profiles);
  const tierBeforeA = tierForElo(eloA0, {
    rank: rankedBefore.find((p) => p.id === aP.id)?.rank ?? null,
    total,
  });
  const tierBeforeB = tierForElo(eloB0, {
    rank: rankedBefore.find((p) => p.id === bP.id)?.rank ?? null,
    total,
  });

  const hypothetical = state.profiles.map((profile) => {
    if (profile.id === aP.id) return { ...profile, elo: eloA1 };
    if (profile.id === bP.id) return { ...profile, elo: eloB1 };
    return profile;
  });
  const rankedAfter = rankProfiles(hypothetical);
  const tierAfterA = tierForElo(eloA1, {
    rank: rankedAfter.find((p) => p.id === aP.id)?.rank ?? null,
    total,
  });
  const tierAfterB = tierForElo(eloB1, {
    rank: rankedAfter.find((p) => p.id === bP.id)?.rank ?? null,
    total,
  });

  const samplesA = result.samples?.a ?? result.a.sampleCount ?? SCAN_MIN_SAMPLES;
  const samplesB = result.samples?.b ?? result.b.sampleCount ?? SCAN_MIN_SAMPLES;
  const stabilityA = result.stability?.a ?? result.a.stability ?? 0;
  const stabilityB = result.stability?.b ?? result.b.stability ?? 0;
  const at = new Date().toISOString();
  const serial = demo ? 0 : state.history.length + 1;

  const entry = {
    id: uid(),
    at,
    serial,
    demo,
    winner,
    margin,
    call: verdict.call,
    leader: verdict.leader,
    confidence: verdict.confidence,
    source: demo ? "demo" : "camera",
    samples: { a: samplesA, b: samplesB },
    a: makeSide(result.a, aP, eloA0, eloA1, deltaA, tierBeforeA, tierAfterA, stabilityA, samplesA),
    b: makeSide(result.b, bP, eloB0, eloB1, deltaB, tierBeforeB, tierAfterB, stabilityB, samplesB),
  };

  if (!demo) {
    applyOutcome(aP, winner === "draw" ? "D" : winner === "a" ? "W" : "L", at, eloA1);
    applyOutcome(bP, winner === "draw" ? "D" : winner === "b" ? "W" : "L", at, eloB1);
    state.history.unshift(entry);
    if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
    save();
  }

  currentThumbs = { a: result.thumbs?.a || null, b: result.thumbs?.b || null };
  currentResult = entry;
  renderAll();
  renderVerdict(entry);
  go("verdict");

  Audio.scanDone();
  setTimeout(() => {
    Audio.stamp(winner);
    if (winner !== "draw") setTimeout(() => Audio.win(), 320);
  }, 420);

  if (demo) toast("Demo run complete — the local ladder was not touched.");
}

/* -------------------------------------------------------------------------- */
/* Verdict                                                                    */
/* -------------------------------------------------------------------------- */

const PLACEHOLDER_PHOTO = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' width='420' height='520' viewBox='0 0 420 520'><rect width='420' height='520' fill='#16201a'/><g stroke='#c8ff3d' stroke-opacity='.22'><path d='M0 130h420M0 260h420M0 390h420M105 0v520M210 0v520M315 0v520'/></g><text x='210' y='268' fill='#f4efe3' font-family='monospace' font-size='15' text-anchor='middle' letter-spacing='4'>FRAME UNAVAILABLE</text></svg>`,
)}`;

function renderSubgrades(container, side) {
  container.replaceChildren(
    ...METRIC_KEYS.map((key) => {
      const meta = METRIC_META[key];
      const box = node("div", "subgrade");
      if (key === side.dominantKey) box.classList.add("is-best");
      else if (key === side.flawKey) box.classList.add("is-worst");
      box.title = `${meta.full} — ${meta.note}`;
      box.append(node("span", "", meta.label), node("b", "", fmtGrade(side.metrics[key])));
      return box;
    }),
  );
}

function renderSlab(slot, side, entry) {
  const refs =
    slot === "a"
      ? {
          slab: el.slabA,
          grade: el.gradeA,
          subgrades: el.subgradesA,
          serial: el.serialA,
          stability: el.stabilityA,
          photo: el.photoA,
          name: el.slabNameA,
          tier: el.slabTierA,
          before: el.eloBeforeA,
          after: el.eloAfterA,
          delta: el.deltaA,
          dominant: el.dominantA,
          flaw: el.flawA,
          stamp: el.stampA,
        }
      : {
          slab: el.slabB,
          grade: el.gradeB,
          subgrades: el.subgradesB,
          serial: el.serialB,
          stability: el.stabilityB,
          photo: el.photoB,
          name: el.slabNameB,
          tier: el.slabTierB,
          before: el.eloBeforeB,
          after: el.eloAfterB,
          delta: el.deltaB,
          dominant: el.dominantB,
          flaw: el.flawB,
          stamp: el.stampB,
        };

  refs.slab.classList.remove("is-winner", "is-loser", "is-draw");
  if (entry.winner === "draw") refs.slab.classList.add("is-draw");
  else if (entry.winner === slot) refs.slab.classList.add("is-winner");
  else refs.slab.classList.add("is-loser");

  refs.grade.textContent = side.psl.toFixed(1);
  renderSubgrades(refs.subgrades, side);
  refs.serial.textContent = entry.demo ? "DEMO · NOT SAVED" : `CERT · ${pad(entry.serial, 4)}`;
  refs.stability.textContent = `${stabilityWord(side.stability)} · ${side.stability}`;
  refs.name.textContent = side.name;
  refs.name.title = side.name;
  refs.tier.textContent = side.tier;
  refs.tier.style.borderColor = side.tierColor;
  refs.tier.title = `${side.tierName} — after this duel`;

  const thumb = currentThumbs[slot];
  refs.photo.onerror = () => {
    refs.photo.onerror = null;
    refs.photo.src = PLACEHOLDER_PHOTO;
  };
  refs.photo.src = thumb || PLACEHOLDER_PHOTO;
  refs.photo.alt = `${side.name} submission frame`;

  refs.before.textContent = String(side.eloBefore);
  refs.after.textContent = String(side.eloAfter);
  refs.delta.textContent = deltaLabel(side.delta);
  refs.delta.classList.remove("is-up", "is-down");
  if (side.delta > 0) refs.delta.classList.add("is-up");
  else if (side.delta < 0) refs.delta.classList.add("is-down");

  refs.dominant.textContent = `DOMINANT — ${side.dominantLabel}`;
  refs.flaw.textContent = `LEAK — ${side.flawLabel}`;

  refs.stamp.classList.remove("is-mogger", "is-even");
  if (entry.winner === "draw") {
    refs.stamp.textContent = "DRAW";
    refs.stamp.classList.add("is-even");
  } else if (entry.winner === slot) {
    refs.stamp.textContent = "MOGGER";
    refs.stamp.classList.add("is-mogger");
  } else {
    refs.stamp.textContent = "MOGGED";
  }
}

function renderReadout(entry) {
  const rows = METRIC_KEYS.map((key) => {
    const meta = METRIC_META[key];
    const av = Number(entry.a.metrics[key]) || 0;
    const bv = Number(entry.b.metrics[key]) || 0;

    const row = node("div", "metric-row");
    const name = node("span", "metric-name", meta.full.toUpperCase());
    name.append(node("span", "", meta.ideal));

    const bars = node("div", "metric-bars");
    const trackA = node("div", "bar-track");
    const fillA = node("span", "bar-fill");
    fillA.style.width = `${Math.max(0, Math.min(100, pslFromRaw(av) * 10))}%`;
    trackA.append(fillA);
    const trackB = node("div", "bar-track");
    const fillB = node("span", "bar-fill b");
    fillB.style.width = `${Math.max(0, Math.min(100, pslFromRaw(bv) * 10))}%`;
    trackB.append(fillB);
    bars.append(trackA, trackB);

    const values = node("div", "metric-values");
    const valueA = node("span", "", fmtGrade(av));
    const valueB = node("span", "", fmtGrade(bv));
    valueA.style.color = av > bv ? "var(--a)" : av < bv ? "var(--muted)" : "var(--bone)";
    valueB.style.color = bv > av ? "var(--b)" : bv < av ? "var(--muted)" : "var(--bone)";
    values.append(valueA, valueB);

    row.append(name, bars, values);
    return row;
  });

  el.metricRows.replaceChildren(...rows);
  const totalFrames = entry.samples.a + entry.samples.b;
  el.readoutNote.textContent = `MEDIAN OF ${totalFrames} FRAMES · ${entry.demo ? "DEMO" : "LOCAL"}`;
  const avgStability = Math.round((entry.a.stability + entry.b.stability) / 2);
  const sure = confidenceLabel(entry.confidence);
  el.confidenceNote.textContent = `STABILITY ${avgStability} / 100 · ${stabilityWord(avgStability)}${sure ? ` · CALL ${sure}` : ""}`;
}

function renderVerdict(entry) {
  if (!entry) return;
  const call = entryCall(entry);
  const sure = confidenceLabel(entry.confidence);
  const winnerName = entry.winner === "draw" ? null : entry[entry.winner].name;
  const loserName = entry.winner === "draw" ? null : entry[entry.winner === "a" ? "b" : "a"].name;
  const leaderName = entry.leader ? entry[entry.leader].name : null;

  el.verdictTitle.classList.toggle("is-draw", entry.winner === "draw");
  el.verdictTitle.textContent = call === "mog" ? "MOGGED." : call === "noise" ? "TOO CLOSE." : "DEAD EVEN.";
  el.verdictSub.textContent =
    call === "mog"
      ? `${winnerName} mogs ${loserName} by ${entry.margin.toFixed(1)} PSL${sure ? ` · ${sure} call confidence` : ""}.`
      : call === "noise"
        ? `${leaderName || "The leader"} is up ${entry.margin.toFixed(1)} PSL, but the gap sits inside scan noise${sure ? ` (${sure} confidence)` : ""}. Hold still and run it back.`
        : `Margin ${entry.margin.toFixed(1)} PSL — inside the draw band. Nobody gets mogged today.`;
  el.verdictKicker.textContent = entry.demo
    ? "UNSANCTIONED DEMO · NOT SAVED"
    : `CERTIFIED RESULT · SUBMISSION ${pad(entry.serial, 3)}`;
  el.verdictDemo.hidden = !entry.demo;

  renderSlab("a", entry.a, entry);
  renderSlab("b", entry.b, entry);

  const ticketLabel = el.deltaTicket.querySelector("span");
  if (ticketLabel) ticketLabel.textContent = entry.winner === "draw" ? "MARGIN" : "MOGGED BY";
  el.deltaTicket.classList.toggle("is-draw", entry.winner === "draw");
  el.deltaValue.textContent = entry.margin.toFixed(1);

  renderReadout(entry);

  requestAnimationFrame(() => {
    restartAnimation(el.slabA);
    restartAnimation(el.slabB);
    restartAnimation(el.stampA);
    restartAnimation(el.stampB);
  });
}

/* -------------------------------------------------------------------------- */
/* Solo score                                                                 */
/* -------------------------------------------------------------------------- */

function finishSolo(result, token) {
  if (token !== battleToken) return;
  const score = result?.solo || result?.a;
  if (!score) {
    throw new Error("The scan did not return a grade. Hold the frame and run it back.");
  }

  phase = "result";
  el.scanHud.hidden = true;
  el.countdown.hidden = true;
  el.scanPercent.textContent = "100%";
  el.scanBar.setAttribute("aria-valuenow", "100");
  if (el.scanBar.firstElementChild) el.scanBar.firstElementChild.style.width = "100%";

  const demo = isDemo || result.source === "demo";
  const band = soloBandFor(score.psl);
  const samples = Math.round(result.samples?.solo ?? result.samples?.a ?? SCAN_MIN_SAMPLES);
  const stability = Math.round(result.stability?.solo ?? result.stability?.a ?? score.stability ?? 0);

  const entry = {
    id: uid(),
    at: new Date().toISOString(),
    serial: demo ? 0 : state.solo.length + 1,
    demo,
    name: displayName("a"),
    psl: round1(score.psl),
    raw: round1(score.raw),
    scale: PSL_CURVE_VERSION,
    metrics: {
      symmetry: round1(score.symmetry),
      jaw: round1(score.jaw),
      eyes: round1(score.eyes),
      harmony: round1(score.harmony),
    },
    tier: band.short,
    tierName: band.name,
    tierColor: band.color,
    stability,
    samples,
    dominantKey: score.dominant?.key || "symmetry",
    dominantLabel: score.dominant?.label || METRIC_META.symmetry.ideal,
    flawKey: score.flaw?.key || "symmetry",
    flawLabel: score.flaw?.label || METRIC_META.symmetry.flaw,
    details: {
      canthalTilt: Number.isFinite(score.details?.canthalTilt) ? score.details.canthalTilt : null,
      gonial: Number.isFinite(score.details?.gonial) ? score.details.gonial : null,
      jawRatio: Number.isFinite(score.details?.jawRatio) ? score.details.jawRatio : null,
      symmetryError: Number.isFinite(score.details?.symmetryError) ? score.details.symmetryError : null,
    },
  };

  currentSolo = entry;
  currentSoloThumb = result.thumbs?.solo || result.thumbs?.a || null;

  if (!demo) {
    state.solo.unshift(entry);
    if (state.solo.length > MAX_SOLO) state.solo.length = MAX_SOLO;
    save();
  }

  setFairness(
    "ok",
    "SCORE CERTIFIED",
    demo ? "Demo run complete. Nothing was saved." : "Saved to your solo history below.",
    "1/1",
  );
  setFighterState("a", "CERTIFIED", "is-live");
  renderFighters();
  renderSoloResult(entry, currentSoloThumb);
  renderSoloHistory();
  updatePrimary();

  Audio.scanDone();
  if (entry.psl >= 7.5) setTimeout(() => Audio.win(), 320);

  el.soloResult.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
  toast(
    demo ? "Demo solo score — nothing was saved." : `Solo score certified: ${entry.psl.toFixed(1)} PSL.`,
  );
}

function renderSoloReadout(entry) {
  const rows = METRIC_KEYS.map((key) => {
    const meta = METRIC_META[key];
    const value = Number(entry.metrics[key]) || 0;

    const row = node("div", "metric-row");
    const name = node("span", "metric-name", meta.full.toUpperCase());
    name.append(node("span", "", meta.ideal));

    const bars = node("div", "metric-bars");
    const track = node("div", "bar-track");
    const fill = node("span", "bar-fill");
    fill.style.width = `${Math.max(0, Math.min(100, pslFromRaw(value) * 10))}%`;
    track.append(fill);
    bars.append(track);

    const values = node("div", "metric-values");
    const shown = node("span", "", fmtGrade(value));
    shown.style.color =
      key === entry.dominantKey ? "var(--a)" : key === entry.flawKey ? "var(--b)" : "var(--bone)";
    values.append(shown);

    row.append(name, bars, values);
    return row;
  });

  el.soloMetricRows.replaceChildren(...rows);
  el.soloReadoutNote.textContent = `MEDIAN OF ${entry.samples} FRAMES · ${entry.demo ? "DEMO" : "LOCAL"}`;
  el.soloConfidence.textContent = `STABILITY ${entry.stability} / 100 · ${stabilityWord(entry.stability)}`;
}

function renderSoloResult(entry, thumb = currentSoloThumb) {
  if (!entry) return;
  const band = soloBandFor(entry.psl);

  el.soloSlab.classList.remove("is-winner", "is-loser", "is-draw");
  if (entry.psl >= 7.5) el.soloSlab.classList.add("is-winner");
  else if (entry.psl < 5.5) el.soloSlab.classList.add("is-loser");
  else el.soloSlab.classList.add("is-draw");

  el.soloGrade.textContent = entry.psl.toFixed(1);
  renderSubgrades(el.soloSubgrades, entry);
  el.soloSerial.textContent = entry.demo ? "DEMO · NOT SAVED" : `CERT · ${pad(entry.serial, 4)}`;
  el.soloStability.textContent = `${stabilityWord(entry.stability)} · ${entry.stability}`;
  el.soloName.textContent = entry.name;
  el.soloName.title = entry.name;
  el.soloTier.textContent = entry.tier;
  el.soloTier.style.borderColor = entry.tierColor;
  el.soloTier.title = `${entry.tierName} — solo band`;
  el.soloDominant.textContent = `DOMINANT — ${entry.dominantLabel}`;
  el.soloFlaw.textContent = `LEAK — ${entry.flawLabel}`;

  el.soloPhoto.onerror = () => {
    el.soloPhoto.onerror = null;
    el.soloPhoto.src = PLACEHOLDER_PHOTO;
  };
  el.soloPhoto.src = thumb || PLACEHOLDER_PHOTO;
  el.soloPhoto.alt = `${entry.name} solo submission frame`;

  el.soloStamp.classList.remove("is-mogger", "is-even");
  el.soloStamp.textContent = entry.tier;
  if (entry.psl >= 7.5) el.soloStamp.classList.add("is-mogger");
  else if (entry.psl >= 5.5) el.soloStamp.classList.add("is-even");

  el.soloKicker.textContent = entry.demo
    ? "UNSANCTIONED DEMO · NOT SAVED"
    : `CERTIFIED SOLO SCORE · ${pad(entry.serial, 3)}`;
  el.soloDemoBadge.hidden = !entry.demo;

  el.soloResultTitle.textContent = band.title;
  el.soloScoreLine.textContent = `${entry.name} · ${entry.psl.toFixed(1)} PSL · TIER ${entry.tierName.toUpperCase()}`;
  el.soloVerdict.textContent = `${band.blurb} Strength: ${entry.dominantLabel.toLowerCase()}. Leak: ${entry.flawLabel.toLowerCase()}.`;
  el.soloDetailLine.textContent = formatSoloDetails(entry);

  renderSoloReadout(entry);
  el.soloResult.hidden = false;

  requestAnimationFrame(() => {
    restartAnimation(el.soloSlab);
    restartAnimation(el.soloStamp);
  });
}

function renderSoloHistory() {
  const entries = Array.isArray(state.solo) ? state.solo : [];
  el.soloHistoryEmpty.hidden = entries.length > 0;
  el.soloHistoryList.hidden = entries.length === 0;

  if (!entries.length) {
    el.soloHistoryStats.textContent = "NO SAVED SCORES";
    el.soloHistoryList.replaceChildren();
    return;
  }

  const best = Math.max(...entries.map((entry) => Number(entry.psl) || 0));
  const average = entries.reduce((sum, entry) => sum + (Number(entry.psl) || 0), 0) / entries.length;
  el.soloHistoryStats.textContent = `${entries.length} SCORE${entries.length === 1 ? "" : "S"} · BEST ${best.toFixed(1)} · AVG ${average.toFixed(1)}`;

  el.soloHistoryList.replaceChildren(
    ...entries.slice(0, 5).map((entry) => {
      const item = node("li", "");
      const date = node("span", "solo-hist-date", formatDate(entry.at));
      const score = node("span", "solo-hist-score", `${Number(entry.psl).toFixed(1)} PSL`);
      const tier = node("span", "solo-hist-tier", entry.tier);
      tier.style.setProperty("--tier", entry.tierColor || "var(--line-strong)");
      tier.title = entry.tierName;
      item.append(date, score, tier);
      return item;
    }),
  );
}

function formatSoloDetails(entry) {
  const d = entry?.details;
  if (!d) return "";
  const parts = [];
  if (Number.isFinite(d.canthalTilt)) {
    const sign = d.canthalTilt >= 0 ? "+" : "−";
    parts.push(`CANTHAL TILT ${sign}${Math.abs(d.canthalTilt).toFixed(1)}°`);
  }
  if (Number.isFinite(d.gonial)) parts.push(`GONIAL ANGLE ${Math.round(d.gonial)}°`);
  if (Number.isFinite(d.jawRatio)) parts.push(`JAW RATIO ${d.jawRatio.toFixed(2)}`);
  if (Number.isFinite(d.symmetryError)) parts.push(`ASYMMETRY ${(d.symmetryError * 100).toFixed(1)}%`);
  return parts.length ? `MEASURED MEDIANS · ${parts.join(" · ")}` : "";
}

function soloResultText(entry) {
  const sideLine =
    `SYM ${fmtGrade(entry.metrics.symmetry)} · JAW ${fmtGrade(entry.metrics.jaw)} · ` +
    `EYE ${fmtGrade(entry.metrics.eyes)} · HAR ${fmtGrade(entry.metrics.harmony)}`;
  return [
    "OMOGGLE · SOLO SCORE",
    `${entry.name}: ${entry.psl.toFixed(1)} PSL — ${entry.tierName.toUpperCase()}`,
    soloBandFor(entry.psl).title,
    `Strength: ${entry.dominantLabel} · Leak: ${entry.flawLabel}`,
    ...(formatSoloDetails(entry) ? [formatSoloDetails(entry)] : []),
    `SUBGRADES / 10 · ${sideLine}`,
    entry.demo ? "DEMO RUN · NOT SAVED" : `SUBMISSION ${pad(entry.serial, 4)} · CERTIFIED LOCALLY`,
    "LOCAL ONLY · OMOGGLE",
  ].join("\n");
}

function soloRunBack() {
  if (mode !== "solo") setMode("solo");
  Audio.click();
  if (!engine?.source) {
    toast("Arm the camera to score again.", true);
    el.feedFrame.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
    return;
  }
  if (phase === "result") {
    phase = "ready";
    setFeedFrameState("live");
  }
  renderFrameReadout();
  updatePrimary();
  el.feedFrame.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
  setTimeout(() => {
    if (phase === "ready" && frameReady()) beginBattle();
    else if (phase === "ready") toast("Center your face to run it back.", true);
  }, 450);
}

/* -------------------------------------------------------------------------- */
/* Toast, share, routing                                                      */
/* -------------------------------------------------------------------------- */

function toast(message, isError = false) {
  clearTimeout(toastTimer);
  el.toast.hidden = false;
  el.toast.classList.toggle("is-error", !!isError);
  el.toastText.textContent = message;
  restartAnimation(el.toast);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 3600);
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the selection fallback */
  }

  const active = document.activeElement;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-1000px";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  if (active && typeof active.focus === "function") active.focus({ preventScroll: true });
  return ok;
}

function resultText(entry) {
  const call = entryCall(entry);
  const sure = confidenceLabel(entry.confidence);
  const winner = entry.winner === "draw" ? null : entry[entry.winner];
  const loser = entry.winner === "draw" ? null : entry[entry.winner === "a" ? "b" : "a"];
  const leader = entry.leader ? entry[entry.leader] : null;
  const sideLine = (side) =>
    `${side.name}: SYM ${fmtGrade(side.metrics.symmetry)} · JAW ${fmtGrade(side.metrics.jaw)} · EYE ${fmtGrade(side.metrics.eyes)} · HAR ${fmtGrade(side.metrics.harmony)}`;
  return [
    "OMOGGLE · MOG BATTLE",
    `${entry.a.name} ${entry.a.psl.toFixed(1)} PSL — ${entry.b.name} ${entry.b.psl.toFixed(1)} PSL`,
    call === "mog"
      ? `${winner.name} mogs ${loser.name} by ${entry.margin.toFixed(1)} PSL${sure ? ` (${sure} call confidence)` : ""}.`
      : call === "noise"
        ? `TOO CLOSE TO CALL · ${leader ? `${leader.name} up ` : ""}${entry.margin.toFixed(1)} PSL inside scan noise${sure ? ` (${sure})` : ""}`
        : `DEAD EVEN · margin ${entry.margin.toFixed(1)} PSL`,
    `ELO ${entry.a.eloBefore} → ${entry.a.eloAfter} (${deltaLabel(entry.a.delta)}) · ${entry.b.eloBefore} → ${entry.b.eloAfter} (${deltaLabel(entry.b.delta)})`,
    `SUBGRADES / 10 · ${sideLine(entry.a)}`,
    `${" ".repeat(14)}· ${sideLine(entry.b)}`,
    entry.demo ? "DEMO RUN · LADDER UNTOUCHED" : `SUBMISSION ${pad(entry.serial, 4)} · CERTIFIED LOCALLY`,
    "LOCAL ONLY · OMOGGLE",
  ].join("\n");
}

function safeReplaceHash(hash) {
  try {
    history.replaceState(null, "", hash);
  } catch {
    /* file:// and unusual environments can refuse this; routing still works */
  }
}

function go(view) {
  const target = `#${view}`;
  if (location.hash !== target) location.hash = target;
  showView(view);
}

function onHashChange() {
  let view = (location.hash || "").replace(/^#/, "");
  if (!VIEW_NAMES.includes(view) || (view === "verdict" && !currentResult)) {
    view = "arena";
    safeReplaceHash("#arena");
  }
  showView(view);
}

function resumeArena() {
  if (phase !== "result") return;
  phase = engine?.source ? "ready" : "idle";
  cancelBattleUI();
  if (engine?.source) {
    setFeedFrameState("live");
    refreshBadge();
    renderFrameReadout();
    updateModeButtons();
  } else {
    setFeedFrameState("idle");
    showIdle(true);
    setFeedStatus("none", "NO FEED");
    setFairness(
      "warn",
      "AWAITING FEED",
      mode === "solo" ? "Arm the camera to begin your solo score." : "Arm the camera to begin the submission.",
      "—",
    );
  }
  updatePrimary();
}

function showView(requested) {
  let view = requested;
  if (view === "verdict" && !currentResult) view = "arena";
  if (!VIEW_NAMES.includes(view)) view = "arena";

  const views = {
    arena: el.viewArena,
    verdict: el.viewVerdict,
    ladder: el.viewLadder,
    ledger: el.viewLedger,
  };
  for (const [name, section] of Object.entries(views)) section.hidden = name !== view;

  for (const tab of el.tabs) {
    const active = tab.dataset.view === view;
    tab.classList.toggle("is-active", active);
    if (active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }

  if (view === "arena") resumeArena();
  if (view === "ladder") renderLadder();
  if (view === "ledger") renderLedger();
  if (view === "verdict" && currentResult) renderVerdict(currentResult);

  const titles = {
    arena: "OMOGGLE — Mog Battle System",
    verdict: "Certified Result — OMOGGLE",
    ladder: "The Ladder — OMOGGLE",
    ledger: "The Ledger — OMOGGLE",
  };
  document.title = titles[view];

  if (view !== lastView) {
    window.scrollTo(0, 0);
    if (view === "verdict") {
      el.verdictTitle.setAttribute("tabindex", "-1");
      requestAnimationFrame(() => el.verdictTitle.focus({ preventScroll: true }));
    }
  }
  lastView = view;
}

/* -------------------------------------------------------------------------- */
/* Resets and rematch                                                         */
/* -------------------------------------------------------------------------- */

function resetLadder() {
  const settings = { ...state.settings };
  state = defaultState();
  state.settings = settings;
  currentResult = null;
  currentThumbs = { a: null, b: null };
  currentSolo = null;
  currentSoloThumb = null;
  el.soloResult.hidden = true;
  ladderFilter = "all";
  el.resetConfirm.hidden = true;
  el.clearConfirm.hidden = true;
  save();
  renderAll();
  renderSoloHistory();
  updateEngineLabels();
  updateModeButtons();
  updatePrimary();
  toast("Ladder wiped. Both fighters restart at 1000, solo scores erased.");
  Audio.click();
}

function clearLedger() {
  state.history = [];
  el.clearConfirm.hidden = true;
  save();
  renderStats();
  renderLadder();
  renderLedger();
  toast("Ledger cleared. Profiles and Elo are untouched.");
  Audio.click();
}

function runBack() {
  if (mode === "solo") {
    soloRunBack();
    return;
  }
  Audio.click();
  go("arena");
  if (!engine?.source) {
    toast("Arm the camera to run it back.", true);
    return;
  }
  setTimeout(() => {
    if (phase === "ready" && latestFaces.count === 2 && latestFaces.fair?.ok) {
      beginBattle();
    } else {
      toast("Line up both faces to run it back.", true);
    }
  }, 450);
}

function toggleDemoSource() {
  if (phase === "loading" || phase === "countdown" || phase === "scanning") return;
  Audio.click();
  if (isDemo && engine?.source) armCamera();
  else armDemo({ auto: false });
}

/* -------------------------------------------------------------------------- */
/* Wiring                                                                     */
/* -------------------------------------------------------------------------- */

function abortCountdown(message) {
  battleToken += 1;
  cancelBattleUI();
  phase = engine?.source ? "ready" : "idle";
  setFeedFrameState(engine?.source ? "live" : "idle");
  refreshBadge();
  if (engine?.source) {
    renderFrameReadout();
  } else {
    showIdle(true);
    setFeedStatus("none", "NO FEED");
    setFairness(
      "warn",
      "AWAITING FEED",
      mode === "solo" ? "Arm the camera to begin your solo score." : "Arm the camera to begin.",
      "—",
    );
  }
  updatePrimary();
  toast(message, true);
  Audio.error();
}

function bindName(slot) {
  const input = slot === "a" ? el.nameA : el.nameB;
  const fallback = slot === "a" ? "PLAYER A" : "PLAYER B";

  input.addEventListener("input", () => {
    const profile = profileFor(slot);
    if (!profile) return;
    profile.name = input.value;
    updateEngineLabels();
    saveSoon();
  });

  input.addEventListener("blur", () => {
    const profile = profileFor(slot);
    if (!profile) return;
    const name = sanitizeName(input.value, fallback);
    profile.name = name;
    input.value = name;
    updateEngineLabels();
    save();
    renderFighters();
    renderLadder();
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      input.blur();
    }
  });
}

el.primaryBtn.addEventListener("click", () => {
  if (el.primaryBtn.dataset.action === "scan") beginBattle();
  else armCamera();
});

el.idleArmBtn.addEventListener("click", () => armCamera());
el.idleDemoBtn.addEventListener("click", () => {
  Audio.click();
  armDemo({ auto: true });
});

el.feedDemoBtn.addEventListener("click", toggleDemoSource);
el.sheetDemoBtn.addEventListener("click", toggleDemoSource);

el.mirrorBtn.addEventListener("click", () => {
  if (phase === "countdown" || phase === "scanning") {
    toast("Finish the scan before flipping the feed.", true);
    return;
  }
  state.settings.mirror = !state.settings.mirror;
  engine?.setMirror(state.settings.mirror);
  el.mirrorBtn.setAttribute("aria-pressed", String(state.settings.mirror));
  save();
  Audio.click();
});

el.gridBtn.addEventListener("click", () => {
  state.settings.grid = !state.settings.grid;
  engine?.setGrid(state.settings.grid);
  el.gridBtn.setAttribute("aria-pressed", String(state.settings.grid));
  save();
  Audio.click();
});

el.soundBtn.addEventListener("click", () => {
  state.settings.sound = !state.settings.sound;
  Audio.setEnabled(state.settings.sound);
  updateSoundUI();
  save();
  toast(state.settings.sound ? "Sound on — countdown, scan, and stamp." : "Sound off.");
});

el.swapBtn.addEventListener("click", () => {
  if (el.swapBtn.disabled) return;
  const previous = { ...state.slots };
  state.slots = { a: previous.b, b: previous.a };
  save();
  renderFighters();
  renderLadder();
  updateEngineLabels();
  Audio.click();
  toast("Sides swapped — Elo and records moved with the names.");
});

for (const tab of el.tabs) {
  tab.addEventListener("click", () => {
    Audio.click();
    go(tab.dataset.view);
  });
}

el.brand?.addEventListener("click", (event) => {
  event.preventDefault();
  Audio.click();
  go("arena");
  window.scrollTo(0, 0);
});

el.backToLab.addEventListener("click", () => {
  Audio.click();
  go("arena");
});

el.verdictLadderBtn.addEventListener("click", () => {
  Audio.click();
  go("ladder");
});

el.rematchBtn.addEventListener("click", runBack);

el.modeDuoBtn.addEventListener("click", () => setMode("duo"));
el.modeSoloBtn.addEventListener("click", () => setMode("solo"));

el.soloRematchBtn.addEventListener("click", soloRunBack);

el.soloCopyBtn.addEventListener("click", async () => {
  if (!currentSolo) return;
  Audio.click();
  const ok = await copyText(soloResultText(currentSolo));
  toast(ok ? "Solo result copied — paste it in the group chat." : "Clipboard blocked by the browser. Try selecting the result manually.", !ok);
});

el.shareBtn.addEventListener("click", async () => {
  if (!currentResult) return;
  Audio.click();
  const ok = await copyText(resultText(currentResult));
  toast(
    ok
      ? "Result copied — paste it in the group chat."
      : "Clipboard blocked by the browser. Try selecting the result manually.",
    !ok,
  );
});

el.ledgerCta.addEventListener("click", () => {
  Audio.click();
  go("arena");
});

el.resetLadderBtn.addEventListener("click", () => {
  el.clearConfirm.hidden = true;
  el.resetConfirm.hidden = false;
  el.cancelReset.focus();
});

el.cancelReset.addEventListener("click", () => {
  el.resetConfirm.hidden = true;
  el.resetLadderBtn.focus();
});

el.confirmReset.addEventListener("click", resetLadder);

el.clearLedgerBtn.addEventListener("click", () => {
  el.resetConfirm.hidden = true;
  el.clearConfirm.hidden = false;
  el.cancelClear.focus();
});

el.cancelClear.addEventListener("click", () => {
  el.clearConfirm.hidden = true;
  el.clearLedgerBtn.focus();
});

el.confirmClear.addEventListener("click", clearLedger);

bindName("a");
bindName("b");

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  let handled = false;
  if (!el.resetConfirm.hidden) {
    el.resetConfirm.hidden = true;
    el.resetLadderBtn.focus();
    handled = true;
  }
  if (!el.clearConfirm.hidden) {
    el.clearConfirm.hidden = true;
    el.clearLedgerBtn.focus();
    handled = true;
  }
  if (!handled && phase === "countdown") {
    abortCountdown("Countdown cancelled. Line up the frame and retry.");
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && phase === "countdown") {
    abortCountdown("Countdown paused — the tab went to the background.");
  }
});

window.addEventListener("hashchange", onHashChange);

window.addEventListener("beforeunload", () => {
  save();
});

/* -------------------------------------------------------------------------- */
/* Boot                                                                       */
/* -------------------------------------------------------------------------- */

function init() {
  el.mirrorBtn.setAttribute("aria-pressed", String(!!state.settings.mirror));
  el.gridBtn.setAttribute("aria-pressed", String(!!state.settings.grid));
  if (state.settings.sound) Audio.setEnabled(true, { play: false });

  renderAll();
  updateModeToggle();
  renderSoloHistory();
  if (currentSolo) renderSoloResult(currentSolo, null);
  renderSoloVisibility();

  showIdle(true);
  showLoading(false);
  setFeedFrameState("idle");
  setFeedStatus("none", "NO FEED");
  setBadge("OFFLINE", "");
  setFairness("idle", "AWAITING FEED", "Arm the camera to begin the submission.", "—");
  setFighterState("a", "STANDBY", "");
  setFighterState("b", "STANDBY", "");
  resetScanUI();
  el.scanHud.hidden = true;
  el.countdown.hidden = true;
  el.feedHint.textContent = feedHintDefault;
  updatePrimary();

  let initial = (location.hash || "").replace(/^#/, "");
  if (!VIEW_NAMES.includes(initial) || (initial === "verdict" && !currentResult)) {
    initial = "arena";
    safeReplaceHash("#arena");
  }
  showView(initial);

  const demoRequested = new URLSearchParams(location.search).get("demo") === "1";
  if (demoRequested) {
    if (initial !== "arena") {
      safeReplaceHash("#arena");
      showView("arena");
    }
    setTimeout(() => {
      if (phase === "idle" || phase === "error") armDemo({ auto: true });
    }, 280);
  }

  document.addEventListener(
    "pointerdown",
    () => {
      Audio.unlock();
    },
    { once: true },
  );
}

init();
