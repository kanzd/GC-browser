// Original soundtrack for the second Cove keynote film (Test Lab, Devices,
// SEO), synthesized from code (no samples, no third-party music).
//   node video/keynote2/compose.js            -> soundtrack.wav, loudness-normalized
//   node video/keynote2/compose.js raw.wav    -> un-normalized 32-bit float WAV (for analysis)
// Timing comes from timeline.js so every cut lands on a bar line; the second act
// (the dark web-app chapter) moves up a whole step.
const fs = require('fs');
const path = require('path');

const T = require('./timeline.js');
const SR = 48000;
const BEAT = 60 / T.bpm;
const BAR = BEAT * T.beatsPerBar;
const LEN = Math.ceil((T.duration + 2.5) * SR);
const L = new Float32Array(LEN), R = new Float32Array(LEN);
const verbL = new Float32Array(LEN), verbR = new Float32Array(LEN); // reverb send
const dlyL = new Float32Array(LEN), dlyR = new Float32Array(LEN);   // delay send
const duck = new Float32Array(LEN).fill(1);                         // sidechain gain

// Deterministic randomness so every render sounds the same.
let seed = 0x5eed;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const noise = () => rand() * 2 - 1;
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const at = (bar, beat = 0) => (bar * T.beatsPerBar + beat) * BEAT;
const TAU = Math.PI * 2;

function add(buf, i, v) { if (i >= 0 && i < LEN) buf[i] += v; }
function mix(i, v, pan = 0, { verb = 0, delay = 0 } = {}) {
  const gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
  add(L, i, v * gl); add(R, i, v * gr);
  if (verb) { add(verbL, i, v * gl * verb); add(verbR, i, v * gr * verb); }
  if (delay) { add(dlyL, i, v * gl * delay); add(dlyR, i, v * gr * delay); }
}

// ------------------------------------------------------------ harmony
// Dmaj7 | Bm9 | Gmaj7 | Asus4 -> A   (one chord per bar, 4-bar loop)
const CHORDS = [
  { root: 38, pad: [50, 57, 61, 66, 69], arp: [62, 66, 69, 73, 74, 78] },
  { root: 35, pad: [47, 54, 61, 62, 66], arp: [59, 62, 66, 69, 71, 73] },
  { root: 31, pad: [43, 50, 54, 59, 62], arp: [55, 59, 62, 66, 67, 71] },
  { root: 33, pad: [45, 52, 57, 62, 64], arp: [57, 62, 64, 69, 74, 76], resolve: [45, 52, 57, 61, 64] },
];
const KEY = T.music || { keyChangeBar: 999, semitones: 0 };
const tr = (bar) => (bar >= KEY.keyChangeBar ? KEY.semitones : 0);
const up = (list, n) => list.map((m) => m + n);
const chordAt = (bar) => {
  const c = CHORDS[((bar % 4) + 4) % 4], n = tr(bar);
  return { root: c.root + n, pad: up(c.pad, n), arp: up(c.arp, n), resolve: c.resolve && up(c.resolve, n) };
};

// ---------------------------------------------------------- instruments

// Warm pad: three detuned band-limited saws per note through a 2-pole lowpass.
function pad(t0, dur, notes, { gain = 0.05, cutoff = 1400, attack = 0.9, release = 1.6, pan = 0 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor((dur + release) * SR);
  notes.forEach((m, k) => {
    const detunes = [-0.09, 0, 0.11];
    const phases = detunes.map(() => rand());
    let lp1 = 0, lp2 = 0;
    const f = cutoff / SR, a = 1 - Math.exp(-TAU * f);
    const p = pan + (k / (notes.length - 1 || 1) - 0.5) * 0.6;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let s = 0;
      detunes.forEach((d, j) => {
        const fr = mtof(m + d) / SR;
        phases[j] = (phases[j] + fr) % 1;
        let saw = 2 * phases[j] - 1;
        // polyBLEP anti-aliasing
        const ph = phases[j];
        if (ph < fr) { const x = ph / fr; saw -= x + x - x * x - 1; } else if (ph > 1 - fr) { const x = (ph - 1) / fr; saw -= x * x + x + x + 1; }
        s += saw;
      });
      lp1 += a * (s / 3 - lp1); lp2 += a * (lp1 - lp2);
      const env = Math.min(1, t / attack) * (t > dur ? Math.exp(-(t - dur) / (release / 4)) : 1);
      mix(n0 + i, lp2 * env * gain * (0.8 + 0.2 * Math.sin(TAU * 0.17 * t + k)), p, { verb: 0.35 });
    }
  });
}

// Electric piano: 2-operator FM with a decaying index.
function ep(t0, m, { vel = 1, dur = 0.9, pan = 0, gain = 0.09, delay = 0.25 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor((dur + 0.6) * SR), f = mtof(m);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const idx = 1.6 * Math.exp(-t * 9) + 0.25;
    const mod = Math.sin(TAU * f * t) * idx;
    const car = Math.sin(TAU * f * t + mod) + 0.3 * Math.sin(TAU * 2 * f * t + mod * 0.5) * Math.exp(-t * 5) + 0.12 * Math.sin(TAU * 4 * f * t) * Math.exp(-t * 14);
    const env = (1 - Math.exp(-t * 400)) * Math.exp(-t * 2.6) * (t > dur ? Math.exp(-(t - dur) * 12) : 1);
    mix(n0 + i, car * env * gain * vel, pan, { verb: 0.22, delay });
  }
}

// Bell / chime: inharmonic FM, long decay.
function bell(t0, m, { gain = 0.07, decay = 3.2, pan = 0 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(decay * 1.6 * SR), f = mtof(m);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const mod = Math.sin(TAU * f * 3.5 * t) * 2.2 * Math.exp(-t * 2.5);
    const s = Math.sin(TAU * f * t + mod) + 0.3 * Math.sin(TAU * f * 2.0 * t) * Math.exp(-t * 3);
    const env = (1 - Math.exp(-t * 900)) * Math.exp(-t / (decay / 3));
    mix(n0 + i, s * env * gain, pan, { verb: 0.5, delay: 0.15 });
  }
}

// Bass: sine + lowpassed saw, slight glide-free pluck shape.
function bass(t0, m, dur, { gain = 0.16 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor((dur + 0.1) * SR), f = mtof(m);
  let ph = 0, lp = 0;
  const a = 1 - Math.exp(-TAU * 280 / SR);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph = (ph + f / SR) % 1;
    lp += a * ((2 * ph - 1) - lp);
    const s = Math.sin(TAU * ph) * 0.85 + lp * 0.35;
    const env = (1 - Math.exp(-t * 250)) * (0.75 + 0.25 * Math.exp(-t * 6)) * (t > dur ? Math.exp(-(t - dur) * 40) : 1);
    const i2 = n0 + i;
    if (i2 < LEN) { const v = s * env * gain * duck[i2]; L[i2] += v; R[i2] += v; }
  }
}

function kick(t0, { gain = 0.5 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(0.45 * SR);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = 46 + 95 * Math.exp(-t * 38);
    ph += f / SR;
    const s = Math.sin(TAU * ph) * Math.exp(-t * 7.5) + noise() * 0.08 * Math.exp(-t * 300);
    mix(n0 + i, s * gain, 0);
    // sidechain: pull other parts down briefly after each kick
    const di = n0 + i;
    if (di < LEN) duck[di] = Math.min(duck[di], 1 - 0.38 * Math.exp(-t * 9));
  }
}

function clap(t0, { gain = 0.12 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(0.35 * SR);
  // band-passed noise via two one-pole filters
  let hp = 0, lp = 0, prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const x = noise();
    hp = 0.92 * (hp + x - prev); prev = x;
    lp += 0.35 * (hp - lp);
    const burst = [0, 0.011, 0.022].reduce((s, o) => s + (t >= o ? Math.exp(-(t - o) * 180) : 0), 0) * 0.5 + Math.exp(-t * 16) * 0.7;
    mix(n0 + i, lp * burst * gain, 0.05, { verb: 0.45 });
  }
}

function hat(t0, { gain = 0.035, open = false, pan = 0.25 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor((open ? 0.3 : 0.07) * SR);
  let prev = 0, hp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const x = noise();
    hp = 0.6 * (hp + x - prev); prev = x;
    mix(n0 + i, hp * Math.exp(-t * (open ? 14 : 70)) * gain, pan, { verb: 0.1 });
  }
}

// Filtered-noise sweeps: riser (up, building) and whoosh (short, for cuts).
function sweep(t0, dur, { from = 300, to = 6000, gain = 0.05, shape = 'rise', pan = 0 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(dur * SR);
  let low = 0, band = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const fc = from * (to / from) ** (shape === 'rise' ? p * p : Math.sin(p * Math.PI) ** 0.8);
    const f = 2 * Math.sin(Math.PI * Math.min(fc, SR / 6) / SR);
    const q = 0.55;
    low += f * band; const high = noise() - low - q * band; band += f * high;
    const env = shape === 'rise' ? p ** 2.2 : Math.sin(p * Math.PI) ** 1.5;
    mix(n0 + i, band * env * gain, pan + (shape === 'rise' ? 0 : (p - 0.5) * 0.8), { verb: 0.3 });
  }
}

// Sub "impact" for big moments.
function impact(t0, { gain = 0.35 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(2.5 * SR);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (38 + 30 * Math.exp(-t * 6)) / SR;
    mix(n0 + i, Math.sin(TAU * ph) * Math.exp(-t * 1.6) * gain, 0, { verb: 0.15 });
  }
}

// ------------------------------------------------------------ arrange
const sceneBar = Object.fromEntries(T.scenes.map((s) => [s.id, s.bar]));
const TOTAL_BARS = T.scenes.reduce((m, s) => Math.max(m, s.bar + s.bars), 0);
const BREAKS = [sceneBar.devtitle, sceneBar.devtitle + 1, sceneBar.tltitle, sceneBar.tltitle + 1];
const OUTRO = sceneBar.outro;
const isBreak = (bar) => BREAKS.includes(bar);
const DRIVE = (bar) => (bar >= 10 && bar < 14) || (bar >= 18 && bar < 28) || (bar >= 30 && bar < OUTRO - 1); // 16th hats

// Drums first, so the sidechain envelope exists before ducked parts render.
for (let bar = 0; bar < OUTRO; bar++) {
  if (isBreak(bar)) continue;
  const full = bar >= 8;
  if (bar >= 4) {
    kick(at(bar, 0), { gain: full ? 0.42 : 0.3 });
    kick(at(bar, 2), { gain: full ? 0.39 : 0.27 });
    if (full) kick(at(bar, 2.75), { gain: 0.22 });
  }
  if (full) {
    clap(at(bar, 1)); clap(at(bar, 3));
    for (let e = 0; e < 8; e++) hat(at(bar, e / 2), { gain: e % 2 ? 0.06 : 0.032, pan: e % 2 ? 0.3 : -0.2 });
    if (DRIVE(bar)) for (let s = 0; s < 16; s++) hat(at(bar, s / 4) + (s % 2 ? 0.012 : 0), { gain: 0.011 + (s % 4 === 2 ? 0.008 : 0), pan: -0.45 });
    if (bar % 4 === 3) hat(at(bar, 3.5), { open: true, gain: 0.03 });
  }
}

for (let bar = 0; bar < TOTAL_BARS; bar++) {
  const c = chordAt(bar);
  const t = at(bar);
  const brk = isBreak(bar);
  const outro = bar >= OUTRO;
  const breakPos = bar === BREAKS[0] || bar === BREAKS[2] ? 0 : 1; // first or second bar of a break
  const cutoff = bar < 2 ? 700 : brk ? 900 + breakPos * 900 : outro ? 1100 : bar >= 8 ? 2200 : 1500;
  if (c.resolve && !outro) {
    pad(t, BAR / 2, c.pad, { cutoff, gain: 0.045 });
    pad(t + BAR / 2, BAR / 2, c.resolve, { cutoff, gain: 0.045, attack: 0.3 });
  } else if (outro) {
    if (bar === OUTRO) pad(t, BAR * 2.6, up(CHORDS[0].pad.concat([76]), tr(bar)), { cutoff, gain: 0.05, release: 3.5 });
  } else {
    pad(t, BAR, c.pad, { cutoff, gain: bar < 2 ? 0.04 : 0.045 });
  }
  if (bar >= 2 && !brk && !outro) {
    const pattern = bar >= 8 ? [[0, 0.75], [1.5, 0.4], [2, 0.75], [3, 0.4], [3.5, 0.35]] : [[0, 1.8], [2, 1.8]];
    for (const [b, d] of pattern) bass(at(bar, b), c.root + (b === 3.5 ? 12 : 0), d * BEAT, { gain: bar >= 8 ? 0.135 : 0.11 });
  }
  if (bar >= 2 && !outro) {
    const order = [0, 2, 1, 3, 2, 4, 3, 5];
    const steps = brk ? [0, 2, 4, 6] : [0, 1, 2, 3, 4, 5, 6, 7];
    for (const s of steps) {
      const resolveHalf = c.resolve && s >= 4;
      const n = c.arp[order[s]];
      const m = resolveHalf && n === 62 + tr(bar) ? n - 1 : n;
      const human = (rand() - 0.5) * 0.008;
      ep(at(bar, s / 2) + human, m, { vel: (s % 2 ? 0.72 : 0.95) * (0.9 + rand() * 0.15) * (brk ? 0.8 : 1), pan: s % 2 ? 0.35 : -0.35, dur: brk ? 0.9 : 0.42 });
    }
  }
}

// Melody (bells): the 8-bar theme in the Test Lab chapter, and again for Devices → theme.
const THEME = [ // [bar offset, beat, midi (in D), length]
  [0, 0, 78], [0, 1.5, 76], [0, 2, 74],
  [1, 0, 73], [1, 1, 74], [1, 2, 76],
  [2, 0, 79], [2, 1.5, 78], [2, 2, 74],
  [3, 0, 76], [3, 1, 73], [3, 2, 69],
  [4, 0, 78], [4, 1.5, 76], [4, 2, 74], [4, 3, 73],
  [5, 0, 71], [5, 1, 73], [5, 2, 76],
  [6, 0, 74],
  [7, 0, 73], [7, 2, 76],
];
for (const start of [18, 30]) {
  for (const [ob, beat, m] of THEME) {
    const bar = start + ob;
    if (bar >= OUTRO) continue;
    bell(at(bar, beat), m + tr(bar), { gain: 0.045, decay: 2.4, pan: 0.1 });
  }
}

// Sound design synced to picture.
bell(0.55, 74, { gain: 0.06, decay: 4 }); bell(0.56, 81, { gain: 0.035, decay: 4, pan: 0.2 });   // logo
bell(at(1, 2), 78, { gain: 0.03, decay: 3, pan: -0.2 });                                          // tagline
sweep(at(7), BAR, { from: 250, to: 7000, gain: 0.07 });                                           // riser into the groove
impact(at(8), { gain: 0.32 });
// "Test Lab." title: a bell chord in the new key, then a long riser into the drop.
const tl0 = at(sceneBar.tltitle) + 0.55;
bell(tl0, 76, { gain: 0.06, decay: 4.5 }); bell(tl0 + 0.02, 83, { gain: 0.04, decay: 4.5, pan: 0.25 }); bell(tl0 + 0.04, 80, { gain: 0.035, decay: 4.5, pan: -0.25 });
sweep(at(sceneBar.tltitle + 1), BAR, { from: 250, to: 7500, gain: 0.075 });
impact(at(sceneBar.tlrecord), { gain: 0.34 });
// Recording: a soft tick for each captured step.
for (let k = 1; k <= 10; k++) bell(at(sceneBar.tlrecord) + 1.55 + k * 0.26, 93 + tr(16), { gain: 0.016, decay: 0.5, pan: 0.3 });
// Run finished: a small rising chime.
[0, 0.08, 0.16].forEach((d, i) => bell(at(sceneBar.tlrun) + 2.3 + d, [81, 85, 88][i] + tr(20) - 2, { gain: 0.03, decay: 1.6, pan: -0.2 + i * 0.2 }));
// New regression: a low, soft alert.
bell(at(sceneBar.tlvisual) + 2.55, 57 + tr(24), { gain: 0.05, decay: 1.2 });
sweep(at(OUTRO - 1, 2), BAR / 2, { from: 300, to: 5000, gain: 0.05 });                            // into outro
impact(at(OUTRO) + 0.02, { gain: 0.26 });
const o0 = at(OUTRO) + 0.4, ot = tr(OUTRO);
bell(o0, 74 + ot, { gain: 0.07, decay: 5 }); bell(o0 + 0.02, 81 + ot, { gain: 0.045, decay: 5, pan: 0.25 }); bell(o0 + 0.04, 78 + ot, { gain: 0.035, decay: 5, pan: -0.25 });
for (const s of T.scenes) {
  if (['intro', 'devtitle', 'tltitle', 'tlrecord', 'outro'].includes(s.id)) continue;
  sweep(at(s.bar) - 0.35, 0.8, { from: 400, to: 3800, gain: 0.028, shape: 'whoosh', pan: -0.1 });
}
sweep(at(sceneBar.devices) + 4.0 - 0.35, 0.8, { from: 400, to: 3800, gain: 0.026, shape: 'whoosh', pan: 0.1 }); // devices: second half

// Apply sidechain to the melodic layers already mixed (pads/EP/bells).
for (let i = 0; i < LEN; i++) { L[i] *= 0.65 + 0.35 * duck[i]; R[i] *= 0.65 + 0.35 * duck[i]; }

// ------------------------------------------------------------ effects
// Ping-pong delay, dotted eighth.
{
  const d = Math.floor(BEAT * 0.75 * SR);
  const bl = new Float32Array(LEN), br = new Float32Array(LEN);
  let lpl = 0, lpr = 0;
  for (let i = 0; i < LEN; i++) {
    const fl = i >= d ? br[i - d] : 0, fr = i >= d ? bl[i - d] : 0;
    lpl += 0.35 * (fl - lpl); lpr += 0.35 * (fr - lpr); // darken repeats
    bl[i] = dlyL[i] + lpr * 0.38; br[i] = dlyR[i] + lpl * 0.38;
    L[i] += lpl * 0.5; R[i] += lpr * 0.5;
    verbL[i] += lpl * 0.15; verbR[i] += lpr * 0.15;
  }
}
// Freeverb (8 combs + 4 allpasses per side).
function freeverb(input, spread) {
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((n) => Math.round((n + spread) * SR / 44100));
  const aps = [556, 441, 341, 225].map((n) => Math.round((n + spread) * SR / 44100));
  const out = new Float32Array(LEN);
  const room = 0.86, damp = 0.35;
  for (const size of combs) {
    const buf = new Float32Array(size); let idx = 0, store = 0;
    for (let i = 0; i < LEN; i++) {
      const y = buf[idx];
      store = y * (1 - damp) + store * damp;
      buf[idx] = input[i] * 0.015 + store * room;
      out[i] += y;
      if (++idx >= size) idx = 0;
    }
  }
  for (const size of aps) {
    const buf = new Float32Array(size); let idx = 0;
    for (let i = 0; i < LEN; i++) {
      const bo = buf[idx];
      const y = -out[i] + bo;
      buf[idx] = out[i] + bo * 0.5;
      out[i] = y;
      if (++idx >= size) idx = 0;
    }
  }
  return out;
}
const rvL = freeverb(verbL, 0), rvR = freeverb(verbR, 23);
for (let i = 0; i < LEN; i++) { L[i] += rvL[i] * 0.9; R[i] += rvR[i] * 0.9; }

// ------------------------------------------------------------ master
// Gentle high-pass (remove DC/rumble), soft saturation, fade out the tail.
let hpl = 0, hpr = 0, pl = 0, pr = 0, shl = 0, shr = 0;
const shelfA = 1 - Math.exp(-TAU * 3200 / SR); // high-shelf corner
const fadeStart = Math.floor((T.duration - 1.2) * SR), fadeEnd = Math.floor((T.duration + 0.8) * SR);
for (let i = 0; i < LEN; i++) {
  hpl = 0.9993 * (hpl + L[i] - pl); pl = L[i];
  hpr = 0.9993 * (hpr + R[i] - pr); pr = R[i];
  let g = 1;
  if (i > fadeStart) g = Math.max(0, 1 - (i - fadeStart) / (fadeEnd - fadeStart)) ** 1.5;
  shl += shelfA * (hpl - shl); shr += shelfA * (hpr - shr);
  const bl = hpl + 0.7 * (hpl - shl), br = hpr + 0.7 * (hpr - shr); // ~+4.6 dB above ~3 kHz
  L[i] = Math.tanh(bl * 1.15) * g;
  R[i] = Math.tanh(br * 1.15) * g;
}

// ------------------------------------------------------------ write WAV
const rawOnly = !!process.argv[2];
const out = rawOnly ? process.argv[2] : path.join(__dirname, 'soundtrack-raw.wav');
const frames = Math.floor((T.duration + 1) * SR);
const data = Buffer.alloc(frames * 8);
for (let i = 0; i < frames; i++) { data.writeFloatLE(L[i], i * 8); data.writeFloatLE(R[i], i * 8 + 4); }
const h = Buffer.alloc(44);
h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22);
h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 8, 28); h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34);
h.write('data', 36); h.writeUInt32LE(data.length, 40);
fs.writeFileSync(out, Buffer.concat([h, data]));
console.log(`wrote ${out} (${(frames / SR).toFixed(1)} s)`);

// Two-pass EBU R128 normalization to streaming loudness.
if (!rawOnly) {
  const { execFileSync, spawnSync } = require('child_process');
  const target = 'I=-16:TP=-1.5:LRA=11';
  // Pass 1: measure (ffmpeg prints loudnorm's JSON on stderr).
  const err = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', out, '-af', `loudnorm=${target}:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const m = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
  const final = path.join(__dirname, 'soundtrack.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', out, '-af',
    `loudnorm=${target}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`,
    '-ar', '48000', '-c:a', 'pcm_s24le', final]);
  fs.unlinkSync(out);
  console.log(`wrote ${final} (normalized from ${m.input_i} LUFS)`);
}
