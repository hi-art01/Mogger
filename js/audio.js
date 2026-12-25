/**
 * OMOGGLE — fight-night audio.
 *
 * A tiny WebAudio synth. No files, no network, no autoplay: the context is
 * only created after the user enables sound (a gesture), and every sound is
 * generated from oscillators and short noise bursts. Off by default.
 */

let ctx = null;
let master = null;
let enabled = false;
let noiseBuffer = null;

function ensureContext() {
  if (typeof window === "undefined") return null;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  if (!ctx) {
    ctx = new AudioCtor();
    master = ctx.createGain();
    master.gain.value = 0.16;
    master.connect(ctx.destination);
  }
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

function getNoiseBuffer(c) {
  if (noiseBuffer && noiseBuffer.sampleRate === c.sampleRate) return noiseBuffer;
  const frames = Math.floor(c.sampleRate * 0.35);
  noiseBuffer = c.createBuffer(1, frames, c.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let i = 0; i < frames; i += 1) data[i] = Math.random() * 2 - 1;
  return noiseBuffer;
}

function tone({ freq = 440, to = null, dur = 0.09, type = "sine", gain = 0.35, delay = 0 }) {
  if (!enabled) return;
  const c = ensureContext();
  if (!c) return;
  const start = c.currentTime + Math.max(0, delay);
  const osc = c.createOscillator();
  const amp = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(30, freq), start);
  if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), start + dur);
  amp.gain.setValueAtTime(0.0001, start);
  amp.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), start + 0.008);
  amp.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  osc.connect(amp);
  amp.connect(master);
  osc.start(start);
  osc.stop(start + dur + 0.03);
}

function noise({ dur = 0.12, gain = 0.2, delay = 0, cutoff = 1400, q = 0.7 } = {}) {
  if (!enabled) return;
  const c = ensureContext();
  if (!c) return;
  const start = c.currentTime + Math.max(0, delay);
  const src = c.createBufferSource();
  src.buffer = getNoiseBuffer(c);
  const filter = c.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(cutoff, start);
  filter.Q.value = q;
  const amp = c.createGain();
  amp.gain.setValueAtTime(Math.max(0.0002, gain), start);
  amp.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  src.connect(filter);
  filter.connect(amp);
  amp.connect(master);
  src.start(start);
  src.stop(start + dur + 0.02);
}

export const Audio = {
  get enabled() {
    return enabled;
  },

  setEnabled(value, { play = true } = {}) {
    const next = !!value;
    const was = enabled;
    enabled = next;
    if (enabled && !was && play) this.click();
  },

  /** Call from any user gesture so a persisted "on" setting can wake up. */
  unlock() {
    if (!enabled) return;
    ensureContext();
  },

  click() {
    tone({ freq: 880, dur: 0.035, type: "square", gain: 0.12 });
  },

  tick() {
    tone({ freq: 620, dur: 0.06, type: "square", gain: 0.15 });
    tone({ freq: 930, dur: 0.05, type: "sine", gain: 0.1, delay: 0.01 });
  },

  go() {
    noise({ dur: 0.16, gain: 0.12, cutoff: 2200 });
    tone({ freq: 360, to: 720, dur: 0.16, type: "triangle", gain: 0.3 });
    tone({ freq: 1080, dur: 0.14, type: "sine", gain: 0.2, delay: 0.12 });
  },

  lock() {
    tone({ freq: 240, to: 420, dur: 0.12, type: "sine", gain: 0.22 });
    noise({ dur: 0.06, gain: 0.1, cutoff: 900 });
  },

  scanStart() {
    tone({ freq: 300, to: 760, dur: 0.18, type: "sawtooth", gain: 0.08 });
    noise({ dur: 0.22, gain: 0.08, cutoff: 1800 });
  },

  scanDone() {
    tone({ freq: 920, dur: 0.1, type: "sine", gain: 0.22 });
    tone({ freq: 1380, dur: 0.12, type: "sine", gain: 0.16, delay: 0.07 });
  },

  stamp(winner = "a") {
    noise({ dur: 0.2, gain: 0.32, cutoff: 520 });
    tone({ freq: 96, to: 52, dur: 0.24, type: "sine", gain: 0.38 });
    if (winner === "draw") {
      tone({ freq: 330, dur: 0.18, type: "triangle", gain: 0.14, delay: 0.18 });
      tone({ freq: 330, dur: 0.18, type: "triangle", gain: 0.14, delay: 0.32 });
    } else {
      tone({ freq: 660, dur: 0.09, type: "square", gain: 0.1, delay: 0.2 });
      tone({ freq: 990, dur: 0.12, type: "square", gain: 0.09, delay: 0.3 });
    }
  },

  win() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => tone({ freq, dur: 0.16, type: "triangle", gain: 0.16, delay: 0.1 + i * 0.07 }));
  },

  lose() {
    tone({ freq: 294, to: 196, dur: 0.3, type: "sine", gain: 0.14 });
  },

  error() {
    tone({ freq: 240, to: 110, dur: 0.26, type: "sawtooth", gain: 0.12 });
    noise({ dur: 0.1, gain: 0.08, cutoff: 700 });
  },
};
