// Original soundtrack and sound design for the Cove TV spot, synthesized
// in code (no samples, no third-party music): 120 BPM electronic pop in F minor,
// with typing, glitches, clicks and ticks placed on the picture's cues.
//   node video/ad/compose.js            -> soundtrack.wav (-16 LUFS, true peak -1.5 dB; needs ffmpeg)
//   node video/ad/compose.js raw.wav    -> un-normalized 32-bit float WAV
const fs = require('fs');
const path = require('path');

const T = require('./timeline.js');
const SR = 48000;
const BEAT = 60 / T.bpm;
const BAR = BEAT * T.beatsPerBar;
const LEN = Math.ceil((T.duration + 3) * SR);
const L = new Float32Array(LEN), R = new Float32Array(LEN);
const verbL = new Float32Array(LEN), verbR = new Float32Array(LEN);
const dlyL = new Float32Array(LEN), dlyR = new Float32Array(LEN);
const duck = new Float32Array(LEN).fill(1);
const mute = new Float32Array(LEN).fill(1); // for the beat of silence before the payoff

let seed = 0xad5e;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const noise = () => rand() * 2 - 1;
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const at = (bar, beat = 0) => (bar * T.beatsPerBar + beat) * BEAT;
const TAU = Math.PI * 2;
const sceneBar = Object.fromEntries(T.scenes.map((s) => [s.id, s.bar]));

function add(buf, i, v) { if (i >= 0 && i < LEN) buf[i] += v; }
function mix(i, v, pan = 0, { verb = 0, delay = 0 } = {}) {
  const gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
  add(L, i, v * gl); add(R, i, v * gr);
  if (verb) { add(verbL, i, v * gl * verb); add(verbR, i, v * gr * verb); }
  if (delay) { add(dlyL, i, v * gl * delay); add(dlyR, i, v * gr * delay); }
}
const polyblep = (ph, dt) => { if (ph < dt) { const x = ph / dt; return x + x - x * x - 1; } if (ph > 1 - dt) { const x = (ph - 1) / dt; return x * x + x + x + 1; } return 0; };

// ---------------------------------------------------------------- harmony
// Fm | Db | Ab | Eb — one chord per bar from the drop.
const CH = {
  Fm: { root: 41, saw: [53, 56, 60, 65, 68], arp: [65, 68, 72, 75, 77, 80] },
  Db: { root: 37, saw: [53, 56, 61, 65, 68], arp: [61, 65, 68, 73, 77, 80] },
  Ab: { root: 44, saw: [51, 56, 60, 63, 68], arp: [63, 68, 72, 75, 80, 84] },
  Eb: { root: 39, saw: [51, 55, 58, 63, 67], arp: [63, 67, 70, 75, 79, 82] },
};
const LOOP = ['Fm', 'Db', 'Ab', 'Eb'];
const chordAt = (bar) => CH[LOOP[(((bar - 2) % 4) + 4) % 4]];

// ------------------------------------------------------------ instruments
function kick(t0, { gain = 0.62, duckAmt = 0.55 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(0.42 * SR);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (44 + 120 * Math.exp(-t * 32)) / SR;
    const s = Math.sin(TAU * ph) * Math.exp(-t * 6.5) + noise() * 0.12 * Math.exp(-t * 420);
    mix(n0 + i, Math.tanh(s * 1.6) * gain, 0);
    const di = n0 + i;
    if (di < LEN) duck[di] = Math.min(duck[di], 1 - duckAmt * Math.exp(-t * 7));
  }
}
function clap(t0, { gain = 0.16, pan = 0.04 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(0.32 * SR);
  let hp = 0, lp = 0, prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, x = noise();
    hp = 0.9 * (hp + x - prev); prev = x; lp += 0.4 * (hp - lp);
    const burst = [0, 0.009, 0.019].reduce((s, o) => s + (t >= o ? Math.exp(-(t - o) * 200) : 0), 0) * 0.5 + Math.exp(-t * 14) * 0.75;
    mix(n0 + i, lp * burst * gain, pan, { verb: 0.35 });
  }
}
function hat(t0, { gain = 0.04, open = false, pan = 0.25 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor((open ? 0.26 : 0.06) * SR);
  let prev = 0, hp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, x = noise();
    hp = 0.55 * (hp + x - prev); prev = x;
    mix(n0 + i, hp * Math.exp(-t * (open ? 13 : 80)) * gain, pan, { verb: 0.06 });
  }
}
function crash(t0, { gain = 0.09 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(2.6 * SR);
  let prev = 0, hp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, x = noise();
    hp = 0.7 * (hp + x - prev); prev = x;
    mix(n0 + i, hp * Math.exp(-t * 1.6) * gain * (1 - Math.exp(-t * 600)), (rand() - 0.5) * 0.6, { verb: 0.25 });
  }
}
function snare(t0, { gain = 0.1 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(0.18 * SR);
  let ph = 0, hp = 0, prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR; ph += (190 + 60 * Math.exp(-t * 40)) / SR;
    const x = noise(); hp = 0.8 * (hp + x - prev); prev = x;
    mix(n0 + i, (Math.sin(TAU * ph) * 0.5 * Math.exp(-t * 30) + hp * Math.exp(-t * 22)) * gain, -0.05, { verb: 0.25 });
  }
}
// Sub bass (sine) plus a filtered saw bass an octave up, pumping with the kick.
function bass(t0, m, dur, { gain = 0.2 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor((dur + 0.05) * SR);
  const f = mtof(m);
  let ph = 0, ph2 = 0, lp = 0;
  const a = 1 - Math.exp(-TAU * 420 / SR);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph = (ph + f / 2 / SR) % 1; ph2 = (ph2 + f / SR) % 1;
    let saw = 2 * ph2 - 1; saw -= polyblep(ph2, f / SR);
    lp += a * (saw - lp);
    const env = (1 - Math.exp(-t * 300)) * (t > dur ? Math.exp(-(t - dur) * 60) : 1);
    const i2 = n0 + i;
    if (i2 < LEN) { const v = (Math.sin(TAU * ph) * 0.9 + lp * 0.32) * env * gain * duck[i2]; L[i2] += v; R[i2] += v; }
  }
}
// Supersaw: 7 detuned saws per note, stereo, low-passed; ducked by the kick for the pump.
function supersaw(t0, dur, notes, { gain = 0.03, cutoff = 3200, attack = 0.006, release = 0.18, pump = 1, verb = 0.18 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor((dur + release) * SR);
  const det = [-0.2, -0.12, -0.05, 0, 0.05, 0.12, 0.2];
  const fA = 1 - Math.exp(-TAU * cutoff / SR);
  for (const m of notes) {
    const phs = det.map(() => rand());
    let l1 = 0, l2 = 0, r1 = 0, r2 = 0;
    const fr = det.map((d) => mtof(m + d) / SR);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let sl = 0, sr = 0;
      for (let j = 0; j < 7; j++) {
        phs[j] += fr[j]; if (phs[j] >= 1) phs[j] -= 1;
        const s = 2 * phs[j] - 1 - polyblep(phs[j], fr[j]);
        if (j % 2) sl += s; else sr += s;
        if (j === 3) { sl += s * 0.5; sr += s * 0.5; }
      }
      l1 += fA * (sl - l1); l2 += fA * (l1 - l2);
      r1 += fA * (sr - r1); r2 += fA * (r1 - r2);
      const env = Math.min(1, t / attack) * (t > dur ? Math.exp(-(t - dur) / (release / 4)) : 1);
      const i2 = n0 + i;
      if (i2 >= LEN) break;
      const p = 1 - pump * (1 - duck[i2]) * 1.3;
      const g = env * gain * Math.max(0.05, p);
      L[i2] += l2 * g; R[i2] += r2 * g;
      verbL[i2] += l2 * g * verb; verbR[i2] += r2 * g * verb;
    }
  }
}
// Plucked string (Karplus-Strong with fractional delay) for arps and the hook.
function pluck(t0, m, { gain = 0.12, decay = 0.9, pan = 0, bright = 0.5, delay = 0.25, verb = 0.2 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor((decay + 0.3) * SR);
  const f = mtof(m), period = SR / f;
  const N = Math.ceil(period) + 2;
  const buf = new Float32Array(N);
  for (let i = 0; i < N; i++) buf[i] = noise() * (1 - bright) + (i < period / 2 ? 1 : -1) * bright;
  let w = 0;
  const fb = Math.pow(0.001, 1 / (decay * f)); // reach -60 dB after `decay` seconds
  let last = 0;
  for (let i = 0; i < n; i++) {
    const rpos = w - period;
    const r0 = Math.floor(rpos), frac = rpos - r0;
    const a = buf[((r0 % N) + N) % N], b = buf[(((r0 + 1) % N) + N) % N];
    const out = a + (b - a) * frac;
    const y = 0.5 * (out + last) * fb;
    last = out;
    buf[w % N] = y;
    w++;
    const env = 1 - Math.exp(-(i / SR) * 900);
    mix(n0 + i, out * env * gain, pan, { verb, delay });
  }
}
function pad(t0, dur, notes, { gain = 0.04, cutoff = 900, attack = 0.6, release = 1.4, pan = 0 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor((dur + release) * SR);
  notes.forEach((m, k) => {
    const det = [-0.08, 0, 0.09], phs = det.map(() => rand());
    let l1 = 0, l2 = 0;
    const a = 1 - Math.exp(-TAU * cutoff / SR);
    const p = pan + (k / (notes.length - 1 || 1) - 0.5) * 0.7;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let s = 0;
      det.forEach((d, j) => { const fr = mtof(m + d) / SR; phs[j] = (phs[j] + fr) % 1; s += 2 * phs[j] - 1 - polyblep(phs[j], fr); });
      l1 += a * (s / 3 - l1); l2 += a * (l1 - l2);
      const env = Math.min(1, t / attack) * (t > dur ? Math.exp(-(t - dur) / (release / 4)) : 1);
      mix(n0 + i, l2 * env * gain, p, { verb: 0.4 });
    }
  });
}
function bell(t0, m, { gain = 0.06, decay = 2.6, pan = 0 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(decay * 1.5 * SR), f = mtof(m);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const mod = Math.sin(TAU * f * 3.5 * t) * 2 * Math.exp(-t * 2.8);
    const s = Math.sin(TAU * f * t + mod) + 0.3 * Math.sin(TAU * f * 2 * t) * Math.exp(-t * 3);
    mix(n0 + i, s * (1 - Math.exp(-t * 900)) * Math.exp(-t / (decay / 3)) * gain, pan, { verb: 0.45, delay: 0.15 });
  }
}
function sweep(t0, dur, { from = 300, to = 7000, gain = 0.06, shape = 'rise', pan = 0 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(dur * SR);
  let low = 0, band = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const fc = from * (to / from) ** (shape === 'rise' ? p * p : Math.sin(p * Math.PI) ** 0.8);
    const f = 2 * Math.sin(Math.PI * Math.min(fc, SR / 6) / SR);
    low += f * band; const high = noise() - low - 0.5 * band; band += f * high;
    const env = shape === 'rise' ? p ** 2.2 : Math.sin(p * Math.PI) ** 1.5;
    mix(n0 + i, band * env * gain, pan + (shape === 'rise' ? 0 : (p - 0.5) * 0.9), { verb: 0.25 });
  }
}
function impact(t0, { gain = 0.5 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(2.4 * SR);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    ph += (34 + 70 * Math.exp(-t * 9)) / SR;
    mix(n0 + i, (Math.sin(TAU * ph) * Math.exp(-t * 1.7) + noise() * 0.25 * Math.exp(-t * 25)) * gain, 0, { verb: 0.2 });
  }
}
// ----------------------------------------------------------- sound design
function key(t0, { gain = 0.05 } = {}) { // a soft mechanical key
  const n0 = Math.floor(t0 * SR), n = Math.floor(0.05 * SR);
  let bp = 0, lp = 0;
  const g = gain * (0.7 + rand() * 0.6), pan = (rand() - 0.5) * 0.3;
  for (let i = 0; i < n; i++) {
    const t = i / SR, x = noise();
    lp += 0.45 * (x - lp); bp = x - lp;
    const thock = Math.sin(TAU * 180 * t) * Math.exp(-t * 90) * 0.6;
    mix(n0 + i, (bp * Math.exp(-t * 260) + thock) * g, pan, { verb: 0.05 });
  }
}
function uiClick(t0, { gain = 0.11 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(0.08 * SR);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const s = Math.sin(TAU * 2300 * t) * Math.exp(-t * 160) * 0.6 + noise() * Math.exp(-t * 900) * 0.5 + Math.sin(TAU * 240 * t) * Math.exp(-t * 60) * 0.5;
    mix(n0 + i, s * gain, 0.1, { verb: 0.08 });
  }
}
function tick(t0, m, { gain = 0.045, pan = 0.2 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(0.12 * SR), f = mtof(m);
  for (let i = 0; i < n; i++) { const t = i / SR; mix(n0 + i, Math.sin(TAU * f * t) * Math.exp(-t * 45) * gain, pan, { verb: 0.2, delay: 0.1 }); }
}
function glitch(t0, { gain = 0.16 } = {}) {
  const n0 = Math.floor(t0 * SR), n = Math.floor(0.22 * SR);
  let held = 0, ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if (i % 14 === 0) held = noise();
    const f = 1800 * Math.exp(-t * 14) + 120;
    ph = (ph + f / SR) % 1;
    const sq = ph < 0.5 ? 1 : -1;
    const gate = Math.floor(t * 60) % 2 ? 1 : 0.35;
    mix(n0 + i, (held * 0.6 + sq * 0.4) * Math.exp(-t * 11) * gate * gain, (rand() - 0.5) * 0.8, { verb: 0.1 });
  }
}
function alert(t0, { gain = 0.12 } = {}) {
  [[0, 57], [0.16, 53]].forEach(([d, m]) => {
    const n0 = Math.floor((t0 + d) * SR), n = Math.floor(0.3 * SR), f = mtof(m);
    let ph = 0, lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR; ph = (ph + f / SR) % 1;
      lp += 0.12 * ((ph < 0.5 ? 1 : -1) - lp);
      mix(n0 + i, lp * Math.exp(-t * 9) * (1 - Math.exp(-t * 300)) * gain, 0, { verb: 0.3 });
    }
  });
}
function reverseSwell(tEnd, dur, { gain = 0.08 } = {}) {
  const n = Math.floor(dur * SR), n0 = Math.floor((tEnd - dur) * SR);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const p = i / n, x = noise();
    lp += (0.05 + p * 0.5) * (x - lp);
    mix(n0 + i, lp * p ** 3 * gain, (rand() - 0.5) * 0.4, { verb: 0.3 });
  }
}

// --------------------------------------------------------------- arrange
const DROP = sceneBar.brand;           // 2
const CATCH = sceneBar.catch;          // 8
const MONTAGE = sceneBar.montage;      // 12
const PAYOFF = sceneBar.payoff;        // 16
const END = sceneBar.end;              // 19

// Drums
for (let bar = DROP; bar < END; bar++) {
  const montage = bar >= MONTAGE && bar < PAYOFF;
  for (let b = 0; b < 4; b++) {
    if (bar === PAYOFF - 1 && b === 3) continue; // the silent beat
    kick(at(bar, b), { gain: bar === CATCH && b < 2 ? 0.45 : 0.62 });
  }
  clap(at(bar, 1)); clap(at(bar, 3));
  if (montage && bar < PAYOFF - 1) { clap(at(bar, 1.75), { gain: 0.07 }); clap(at(bar, 3.75), { gain: 0.07 }); }
  for (let e = 0; e < 8; e++) {
    if (bar === PAYOFF - 1 && e >= 6) continue;
    if (e % 2) hat(at(bar, e / 2), { open: true, gain: 0.035, pan: 0.25 });
  }
  if (bar >= DROP + 2) for (let s = 0; s < 16; s++) {
    if (bar === PAYOFF - 1 && s >= 12) continue;
    hat(at(bar, s / 4) + (s % 2 ? 0.01 : 0), { gain: 0.012 + (s % 4 === 2 ? 0.01 : 0) + (montage ? 0.006 : 0), pan: -0.4 });
  }
}
// heartbeat in the cold open, snare roll into the drop and into the payoff
kick(at(0, 0) + 0.02, { gain: 0.32, duckAmt: 0.2 }); kick(at(0, 2), { gain: 0.26, duckAmt: 0.2 });
kick(at(1, 0), { gain: 0.3, duckAmt: 0.2 }); kick(at(1, 2), { gain: 0.3, duckAmt: 0.2 });
for (let s = 0; s < 8; s++) snare(at(1, 2) + s * BEAT / 4, { gain: 0.03 + s * 0.012 });
for (let s = 0; s < 8; s++) snare(at(DROP - 1, 3) + s * BEAT / 8, { gain: 0.05 + s * 0.012 });
for (let s = 0; s < 12; s++) snare(at(PAYOFF - 1, 0) + s * BEAT / 4, { gain: 0.03 + s * 0.008 });

// Harmony, bass, arps
pad(0, BAR * 2 + 0.2, [41, 53, 56, 60], { cutoff: 520, gain: 0.05, attack: 1.2 });
for (let bar = DROP; bar < END; bar++) {
  const c = chordAt(bar);
  const t = at(bar);
  const dark = bar === CATCH;
  const big = bar >= PAYOFF;
  const silentTail = bar === PAYOFF - 1 ? BAR * 0.75 : BAR;
  supersaw(t, silentTail - 0.02, big ? c.saw.concat([c.saw[2] + 12]) : c.saw, { gain: big ? 0.026 : 0.022, cutoff: dark ? 900 : big ? 4200 : 3000 });
  // bass: 8th-note pulse with an octave pop
  for (let e = 0; e < 8; e++) {
    if (bar === PAYOFF - 1 && e >= 6) continue;
    bass(at(bar, e / 2), c.root + (e === 3 || e === 7 ? 12 : 0), BEAT / 2 - 0.03, { gain: dark && e < 4 ? 0.12 : 0.2 });
  }
  // 16th pluck arpeggio
  if (bar !== CATCH) for (let s = 0; s < 16; s++) {
    if (bar === PAYOFF - 1 && s >= 12) continue;
    const order = [0, 2, 1, 3, 2, 4, 3, 5, 4, 2, 3, 1, 2, 0, 1, 3];
    pluck(at(bar, s / 4), c.arp[order[s]], { gain: 0.05 + (s % 4 === 0 ? 0.02 : 0), decay: 0.35, pan: s % 2 ? 0.45 : -0.45, bright: 0.25, delay: 0.18, verb: 0.15 });
  }
}
// Montage: a chord stab on every cut.
for (const ts of T.cues.stabs) {
  const bar = Math.floor(ts / BAR + 1e-6);
  supersaw(ts, 0.16, chordAt(bar).saw.map((m) => m + 12), { gain: 0.02, cutoff: 6000, release: 0.12, pump: 0 });
}
// Hook (pluck lead): devices → AI, then an octave up for the payoff.
const HOOK = [
  [[0, 72], [0.75, 68], [1.5, 65], [2, 67], [2.5, 68], [3, 72], [3.5, 75]],
  [[0, 77], [0.75, 75], [1.5, 73], [2, 72], [3, 68]],
  [[0, 75], [0.75, 72], [1.5, 68], [2, 70], [2.5, 72], [3, 75], [3.5, 79]],
  [[0, 79], [0.75, 77], [1.5, 75], [2, 70], [3, 67]],
];
const hookBars = [4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
for (const bar of hookBars) {
  const phrase = HOOK[(bar - 2) % 4];
  const oct = bar >= PAYOFF ? 12 : 0;
  for (const [b, m] of phrase) {
    if (bar === PAYOFF - 1 && b >= 3) continue;
    pluck(at(bar, b), m + oct, { gain: 0.1, decay: 0.7, pan: 0.08, bright: 0.6, delay: 0.3, verb: 0.25 });
    if (bar >= PAYOFF) bell(at(bar, b), m + oct, { gain: 0.018, decay: 1.4, pan: -0.1 });
  }
}
// End card: Db → Eb → Ab, then bells over the logo.
pad(at(END), BAR, [49, 53, 56, 60], { gain: 0.05, cutoff: 1600, attack: 0.05 });
pad(at(END + 1), BAR, [51, 55, 58, 63], { gain: 0.05, cutoff: 1600, attack: 0.3 });
pad(at(END + 2), BAR * 2.2, [44, 56, 60, 63, 67, 70], { gain: 0.055, cutoff: 1800, attack: 0.4, release: 3 });
supersaw(at(END), BAR * 0.5, [49, 53, 56, 61, 65], { gain: 0.02, cutoff: 3000, pump: 0, release: 1.2 });
bass(at(END), 37, BAR - 0.05, { gain: 0.14 }); bass(at(END + 1), 39, BAR - 0.05, { gain: 0.14 }); bass(at(END + 2), 44, BAR * 1.5, { gain: 0.12 });
[[0.1, 80], [0.35, 84], [0.6, 87], [0.85, 91]].forEach(([d, m], i) => bell(at(END) + d, m, { gain: 0.04, decay: 3.5, pan: -0.3 + i * 0.2 }));
[[0, 75], [0.02, 80], [0.04, 84]].forEach(([d, m]) => bell(at(END + 2) + d, m, { gain: 0.035, decay: 5 }));

// Sound design on the picture's cues
T.cues.keys.forEach((tk) => key(tk));
T.cues.glitches.forEach((tg, i) => { glitch(tg); bass(tg, 29 + i, 0.25, { gain: 0.1 }); });
sweep(at(1), BAR, { from: 200, to: 8000, gain: 0.085 });
reverseSwell(at(DROP), 0.9, { gain: 0.09 });
impact(at(DROP), { gain: 0.55 }); crash(at(DROP)); bell(at(DROP) + 0.02, 77, { gain: 0.05, decay: 3 });
T.cues.whooshes.forEach((tw) => sweep(tw - 0.3, 0.6, { from: 500, to: 4500, gain: 0.04, shape: 'whoosh', pan: -0.1 }));
T.cues.clicks.forEach((tc) => uiClick(tc));
T.cues.ticks.forEach((tt, i) => tick(tt, i < 8 ? 88 : 84 + (i - 8), { gain: i < 8 ? 0.035 : 0.04, pan: i % 2 ? 0.25 : -0.1 }));
alert(T.cues.alert);
for (let k = 0; k < 18; k++) tick(T.cues.count[0] + k * 0.055, 76 + k * 0.6, { gain: 0.018, pan: 0 });
T.cues.stabs.forEach((ts) => hat(ts, { open: true, gain: 0.03, pan: -0.2 }));
sweep(at(PAYOFF - 1), BAR * 0.75, { from: 300, to: 9000, gain: 0.08 });
reverseSwell(at(PAYOFF), 0.5, { gain: 0.1 });
impact(at(PAYOFF), { gain: 0.6 }); crash(at(PAYOFF), { gain: 0.11 });
impact(at(END), { gain: 0.42 }); crash(at(END), { gain: 0.08 });

// The beat of silence before "Zero surprises."
{
  const a = Math.floor((at(PAYOFF) - BEAT) * SR), b = Math.floor(at(PAYOFF) * SR);
  for (let i = a; i < b; i++) { const fade = Math.min(1, (i - a) / (0.012 * SR)); mute[i] = 1 - fade * 0.94; }
}

// --------------------------------------------------------------- effects
{
  const d = Math.floor(BEAT * 0.75 * SR);
  const bl = new Float32Array(LEN), br = new Float32Array(LEN);
  let lpl = 0, lpr = 0;
  for (let i = 0; i < LEN; i++) {
    const fl = i >= d ? br[i - d] : 0, fr = i >= d ? bl[i - d] : 0;
    lpl += 0.4 * (fl - lpl); lpr += 0.4 * (fr - lpr);
    bl[i] = dlyL[i] + lpr * 0.35; br[i] = dlyR[i] + lpl * 0.35;
    L[i] += lpl * 0.45; R[i] += lpr * 0.45;
    verbL[i] += lpl * 0.1; verbR[i] += lpr * 0.1;
  }
}
function freeverb(input, spread) {
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617].map((x) => Math.round((x + spread) * SR / 44100));
  const aps = [556, 441, 341, 225].map((x) => Math.round((x + spread) * SR / 44100));
  const out = new Float32Array(LEN);
  for (const size of combs) {
    const buf = new Float32Array(size); let idx = 0, store = 0;
    for (let i = 0; i < LEN; i++) { const y = buf[idx]; store = y * 0.6 + store * 0.4; buf[idx] = input[i] * 0.015 + store * 0.84; out[i] += y; if (++idx >= size) idx = 0; }
  }
  for (const size of aps) {
    const buf = new Float32Array(size); let idx = 0;
    for (let i = 0; i < LEN; i++) { const bo = buf[idx]; const y = -out[i] + bo; buf[idx] = out[i] + bo * 0.5; out[i] = y; if (++idx >= size) idx = 0; }
  }
  return out;
}
const rvL = freeverb(verbL, 0), rvR = freeverb(verbR, 23);
for (let i = 0; i < LEN; i++) { L[i] = (L[i] + rvL[i] * 0.8) * mute[i]; R[i] = (R[i] + rvR[i] * 0.8) * mute[i]; }

// ---------------------------------------------------------------- master
let hpl = 0, hpr = 0, pl = 0, pr = 0, shl = 0, shr = 0;
const shelfA = 1 - Math.exp(-TAU * 3500 / SR);
const fadeStart = Math.floor((T.duration - 1.6) * SR), fadeEnd = Math.floor((T.duration + 0.4) * SR);
for (let i = 0; i < LEN; i++) {
  hpl = 0.9994 * (hpl + L[i] - pl); pl = L[i];
  hpr = 0.9994 * (hpr + R[i] - pr); pr = R[i];
  let g = 1;
  if (i > fadeStart) g = Math.max(0, 1 - (i - fadeStart) / (fadeEnd - fadeStart)) ** 1.4;
  shl += shelfA * (hpl - shl); shr += shelfA * (hpr - shr);
  const bl = hpl + 0.5 * (hpl - shl), br = hpr + 0.5 * (hpr - shr);
  L[i] = Math.tanh(bl * 1.25) * g;
  R[i] = Math.tanh(br * 1.25) * g;
}

// ------------------------------------------------------------- write WAV
const rawOnly = !!process.argv[2];
const out = rawOnly ? process.argv[2] : path.join(__dirname, 'soundtrack-raw.wav');
const frames = Math.floor((T.duration + 0.5) * SR);
const data = Buffer.alloc(frames * 8);
for (let i = 0; i < frames; i++) { data.writeFloatLE(L[i], i * 8); data.writeFloatLE(R[i], i * 8 + 4); }
const h = Buffer.alloc(44);
h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(2, 22);
h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 8, 28); h.writeUInt16LE(8, 32); h.writeUInt16LE(32, 34);
h.write('data', 36); h.writeUInt32LE(data.length, 40);
fs.writeFileSync(out, Buffer.concat([h, data]));
console.log(`wrote ${out} (${(frames / SR).toFixed(1)} s)`);

if (!rawOnly) {
  const { execFileSync, spawnSync } = require('child_process');
  const target = 'I=-16:TP=-1.5:LRA=11';
  const err = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', out, '-af', `loudnorm=${target}:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const m = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
  const final = path.join(__dirname, 'soundtrack.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', out, '-af',
    `loudnorm=${target}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`,
    '-ar', '48000', '-c:a', 'pcm_s24le', final]);
  fs.unlinkSync(out);
  console.log(`wrote ${final} (normalized from ${m.input_i} LUFS)`);
}
