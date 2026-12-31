/* Follow along: works out where in the score someone is playing, from the sound of a piano or from MIDI notes.
   It waits when they stop and goes back when they do. No sound is kept: each moment is turned into 84 numbers and dropped. */
const Follow = (() => {
'use strict';
const LO = 33, N = 80, HOP = .04, EPS = 1e-12; // A1 to E8 in semitones, 25 looks a second

/* The strength of each semitone in the last sixth of a second. */
class Listener {
  constructor(rate) {
    this.rate = rate; this.dec = rate > 30000 ? 2 : 1; const sr = this.sr = rate / this.dec; this.n = 4096; this.need = this.n * this.dec + 8;
    const n = this.n; this.win = Float32Array.from({length:n}, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * (i + .5) / n)); this.re = new Float32Array(n); this.im = new Float32Array(n);
    this.cos = Float32Array.from({length:n / 2}, (_, i) => Math.cos(2 * Math.PI * i / n)); this.sin = Float32Array.from({length:n / 2}, (_, i) => -Math.sin(2 * Math.PI * i / n));
    this.bands = Array.from({length:N}, (_, b) => { const f = 440 * 2 ** ((LO + b - 69) / 12), a = f * 2 ** (-.5 / 12) * n / sr, z = f * 2 ** (.5 / 12) * n / sr, lo = Math.max(1, Math.floor(a)), hi = Math.min(n / 2 - 1, Math.ceil(z)), w = []; for (let k = lo; k <= hi; k++) w.push(Math.max(0, Math.min(1, 1 - (Math.max(a - k, k - z, 0))))); return {lo, w}; });
    this.floor = null; this.peak = 0; this.prev = []; this.fl = 0; this.hist = []; this.a = Math.round(100 * n / sr); this.z = Math.round(4000 * n / sr); this.near = new Float32Array(24);
  }
  fft() {
    const n = this.n, re = this.re, im = this.im; for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) { const h = len >> 1, st = n / len; for (let i = 0; i < n; i += len) for (let k = 0; k < h; k++) { const c = this.cos[k * st], s = this.sin[k * st], x = re[i+k+h] * c - im[i+k+h] * s, y = re[i+k+h] * s + im[i+k+h] * c; re[i+k+h] = re[i+k] - x; im[i+k+h] = im[i+k] - y; re[i+k] += x; im[i+k] += y; } }
  }
  /* How many steady tones are ringing on after a strike. A piano leaves several; talk, steps and a humming room leave almost none.
     A tone counts when it stands far above what's beside it, stayed at one pitch for a quarter of a second, and wasn't there before. */
  ringing() {
    const {re, im, a, z, near, hist} = this, p = new Float32Array(z + 16), pk = new Map(); for (let k = 0; k < z + 16; k++) p[k] = re[k] * re[k] + im[k] * im[k];
    for (let k = a; k < z; k++) { if (!(p[k] > p[k-1] && p[k] >= p[k+1])) continue; let c = 0; for (let j = 3; j <= 14; j++) { near[c++] = p[Math.max(1, k - j)]; near[c++] = p[k + j]; } near.sort(); if (p[k] > 30 * near[12] + 1e-13) pk.set(k, k + .5 * (p[k-1] - p[k+1]) / (p[k-1] - 2 * p[k] + p[k+1])); }
    hist.push({p, pk}); if (hist.length > 40) hist.shift(); const then = hist[hist.length - 7], mid = hist[hist.length - 4]; if (!then) return 0; let n = 0;
    const had = (h, k, x) => { for (let j = k - 1; j <= k + 1; j++) if (h.pk.has(j) && Math.abs(h.pk.get(j) - x) < .6) return true; return false; };
    for (const [k, x] of pk) { if (!had(then, k, x) || !had(mid, k, x)) continue; let low = Infinity; for (const h of hist) low = Math.min(low, Math.max(h.p[k-1], h.p[k], h.p[k+1])); if (p[k] > 6 * low) n++; } return n;
  }
  /* x: at least `need` samples, the newest last. */
  look(x) {
    const n = this.n, d = this.dec, o = x.length - n * d, re = this.re, im = this.im; for (let i = 0; i < n; i++) { const k = o + i * d; re[i] = (d === 2 ? .25 * (x[k-1] || 0) + .5 * x[k] + .25 * (x[k+1] || 0) : x[k]) * this.win[i]; im[i] = 0; } this.fft(); const ring = this.ringing();
    const m = new Float32Array(N); let tot = 0; for (let b = 0; b < N; b++) { const {lo, w} = this.bands[b]; let e = 0; for (let i = 0; i < w.length; i++) { const k = lo + i; e += w[i] * (re[k] * re[k] + im[k] * im[k]); } m[b] = Math.sqrt(e); }
    // steady noise in each band is learned and taken off, and loudness is measured against the loudest of the last while
    if (!this.floor) this.floor = Float32Array.from(m); for (let b = 0; b < N; b++) { this.floor[b] = m[b] < this.floor[b] ? this.floor[b] * .8 + m[b] * .2 : this.floor[b] * 1.004 + 1e-7; m[b] = Math.max(0, m[b] - 1.8 * this.floor[b]); tot = Math.max(tot, m[b]); }
    this.peak = Math.max(tot, this.peak * .9985, .08); const L = new Float32Array(N); for (let b = 0; b < N; b++) L[b] = Math.log1p(60 * m[b] / this.peak); this.prev.push(L); if (this.prev.length > 4) this.prev.shift();
    const P = this.prev[Math.max(0, this.prev.length - 3)], D = new Float32Array(N); let f = 0; for (let b = 0; b < N; b++) { const v = L[b] - P[b]; if (v > .15) { D[b] = v; f += v; } }
    this.fl = Math.max(f, this.fl * .997, 3); return {L, D, flux:f / this.fl, level:tot / this.peak, ring};
  }
}

/* One key as the semitones it sounds in: its overtones, spread a little for the low strings. */
const add = (v, midi, a) => { for (let h = 1; h <= 9; h++) { const x = midi + 12 * Math.log2(h) - LO, b = Math.round(x), g = a * .78 ** (h - 1); if (b >= 0 && b < N) v[b] += g; if (midi + 12 * Math.log2(h) < 57) { if (b > 0 && b <= N) v[b-1] += g * .5; if (b >= -1 && b < N - 1) v[b+1] += g * .5; } } };
/* The same picture made from key presses, so a plugged-in piano is followed the same way, without the microphone. */
class Keys {
  constructor() { this.on = []; this.t = 0; }
  press(midi) { this.on.push({midi, t:this.t, fresh:true}); }
  look() { this.t += HOP; const L = new Float32Array(N), D = new Float32Array(N); let hit = 0; this.on = this.on.filter(k => this.t - k.t < 3); for (const k of this.on) { add(L, k.midi, Math.exp(-(this.t - k.t) / 1.2)); if (k.fresh) { hit = 1; add(D, k.midi, 1); k.fresh = false; } }
    for (let b = 0; b < N; b++) { L[b] = Math.log1p(4 * L[b]); D[b] = Math.log1p(4 * D[b]); } return {L, D, flux:hit ? .6 : 0, keys:true, level:this.on.length ? 1 : 0}; }
}

/* The score as a line of moments, each with the notes that start there and the notes still sounding. */
function moments(score) {
  const by = new Map(); for (const n of score.notes) { if (n.grace) continue; const k = Math.round(n.q * 48); if (!by.has(k)) by.set(k, []); by.get(k).push(n); }
  const ks = [...by.keys()].sort((a, b) => a - b), ev = ks.map(k => { const ns = by.get(k); return {q:k / 48, m:Math.min(...ns.map(n => n.m)), ns, set:new Set(ns.map(n => n.midi))}; });
  let first = -1; ev.forEach((e, i) => { e.sec = score.secAt(e.q); e.bar = e.m !== first; first = e.m; e.dur = Math.max(.05, (i + 1 < ev.length ? score.secAt(ev[i+1] ? ks[i+1] / 48 : e.q) : score.secAt(score.totalQ)) - e.sec); });
  const unit = v => { let s = 0; for (let b = 0; b < N; b++) { v[b] = Math.log1p(4 * v[b]); s += v[b] * v[b]; } s = Math.sqrt(s) || 1; for (let b = 0; b < N; b++) v[b] /= s; return v; };
  ev.forEach((e, i) => { const on = new Float32Array(N), all = new Float32Array(N); for (const n of e.ns) { add(on, n.midi, 1); add(all, n.midi, 1); if (n.trill) { add(on, n.midi + 2, .4); add(all, n.midi + 2, .7); } }
    for (let j = i - 1; j >= 0 && e.sec - ev[j].sec < 3 && i - j < 24; j--) for (const n of ev[j].ns) { const age = e.sec - ev[j].sec, held = n.end > e.q + .02; if (held) add(all, n.midi, .75 * Math.exp(-age / 3)); else if (ev[j].m === e.m) add(all, n.midi, .35 * Math.exp(-age / 1.2)); } // the pedal often carries notes to the end of the bar
    e.roll = e.ns.some(n => n.trill) || e.ns.some(n => n.free); e.on = unit(on); e.all = unit(all); });
  return ev;
}

/* Chosen by trying many settings on played practice sessions, then checked on others. */
const T = {kA:16.2, kS:1.18, onA:.162, onS:6.16, jump:.000986, jumpStill:.0264, skip:.03, hz:.319, noA:.004, mid:.192, far:.004, near:1.5, fwd:.276, st:.002, back:13, ahead:3, win:32.4, winStill:8.78, keep:.992, hop:.841, hopN:5};
/* A chance for every moment in the score: just struck, or sounding on. A strike moves it forward, skips or goes back;
   without one it stays where it is, however long the pause. */
class Line {
  constructor(n) { this.A = new Float64Array(n); this.S = new Float64Array(n); this.age = new Float64Array(n); this.n = n; this.R = null; }
  clear() { this.A.fill(0); this.S.fill(0); this.age.fill(9); }
  copy(o) { this.A.set(o.A); this.S.set(o.S); this.age.set(o.age); }
  /* One look. Answers how well the line explains what was heard, as a logarithm. */
  step(ev, eA, eS, fit, on, J, pace, keys, start) {
    const {n, A, S, age, R} = this, nA = new Float64Array(n), nS = new Float64Array(n), P = new Float64Array(n); let sum = 0; for (let i = 0; i < n; i++) sum += A[i] + S[i]; if (!(sum > 0)) return null;
    const go = j => { if (j < 0) return 0; const x = age[j] / (ev[j].dur * pace); return T.hz * (x > .55 ? 1 : x > .3 ? .35 : .04); }; let z = 0;
    for (let i = 0; i < n; i++) {
      let a = (i ? (S[i-1] + A[i-1] * .5) * go(i - 1) : 0) + (i > 1 ? S[i-2] * go(i - 2) * T.skip : 0) + (i > 2 ? S[i-3] * go(i - 3) * T.skip * .4 : 0) + A[i] * .25 + (keys ? S[i] * (ev[i].roll ? .3 : .02) : 0) + sum * J * R[i]; if (i === start) a += .3 * sum + 1e-3;
      const s = A[i] * .75 + S[i] * (1 - go(i) * .5) + (i ? S[i-1] * go(i - 1) * T.noA : 0); if (a < sum * 1e-9 && s < sum * 1e-10) { P[i] = 9; continue; } if (eS[i] < 0) fit(i);
      nA[i] = a * on * eA[i] * eS[i]; nS[i] = s * (1 - on) * eS[i]; z += nA[i] + nS[i]; P[i] = A[i] + S[i] > 0 ? (S[i] * (1 - go(i) * .5) * (age[i] + HOP) + A[i] * .75 * HOP) / Math.max(EPS, s) : 0;
    }
    if (!(z > 0)) return null; for (let i = 0; i < n; i++) { A[i] = nA[i] / z; S[i] = nS[i] / z; if (A[i] + S[i] < 1e-15) { A[i] = 0; S[i] = Math.max(0, S[i]); } age[i] = P[i]; } return Math.log(z / sum);
  }
}
/* Two of them run side by side. One only knows the bars around the place shown, and that is the one on the screen. The other
   may go anywhere, and takes over only once it has explained the playing clearly better for a while: much in a piece sounds alike. */
class Tracker {
  constructor(score, at = 0) {
    this.score = score; this.ev = moments(score); const n = this.n = this.ev.length; this.by = new Line(n); this.all = new Line(n); this.eA = new Float64Array(n); this.eS = new Float64Array(n); this.nb = score.measures.length;
    this.pace = 1.15; this.t = 0; this.quiet = 0; this.log = []; this.open = 0; this.rings = []; this.back = []; this.place(at);
  }
  /* Put it at a bar, the tapped one or where the passage starts, to wait there for the first strike. */
  place(bar) { let i = this.ev.findIndex(e => e.m >= bar); if (i < 0) i = this.n - 1; this.by.clear(); this.all.clear(); this.by.S[i] = this.all.S[i] = 1; this.start = 1; this.bar = this.ev[i].m; this.best = i; this.sure = 1; this.log = []; this.hold = 0; this.want = -1; this.lead = 0; this.hits = 0; this.Rb = -1; return this.bar; }
  reach(i, wide) { // how likely a fresh start here is: bar lines near the last place come first
    const e = this.ev[i], d = e.m - this.bar; if (!wide && (d < -T.back || d > T.ahead)) return 0; const near = d === 0 || d === -1 ? T.near : d < 0 ? (d >= -4 ? 1 : d >= -12 ? T.mid : T.far) : d <= 2 ? T.fwd : d <= 8 ? T.fwd * .2 : T.far * .5; if (e.bar) return near; return d < -12 || d > 8 ? 0 : near * (Math.abs(e.q - Math.round(e.q)) < .01 ? .12 : .03);
  }
  /* Only a piano moves it. Until one is heard it stays put and keeps the last half second, so that the first notes still count. */
  sound(f) {
    if (f.ring === undefined) return this.step(f); this.rings.push(f.ring); if (this.rings.length > 10) this.rings.shift(); const was = this.open > 0; this.open = Math.max(0, this.open - HOP);
    if (was ? f.ring >= 2 : this.rings.filter(x => x >= 3).length >= 4) this.open = 1.6; this.hears = this.open > 0; if (this.hears && was) return this.step(f);
    this.back.push(f); if (!this.hears) { if (this.back.length > 16) this.back.shift(); this.t += HOP; this.quiet += HOP; return {bar:this.bar, i:this.best, q:this.ev[this.best].q, sure:this.sure}; }
    let out; this.t -= HOP * (this.back.length - 1); for (const b of this.back) out = this.step(b); this.back = []; return out;
  }
  step(f) {
    this.t += HOP; const n = this.n, ev = this.ev, hit = f.flux > T.onA * .6; if (hit && this.quiet > .6) this.fresh = this.t; this.quiet = hit ? 0 : this.quiet + HOP;
    const o = 1 / (1 + Math.exp(-(f.flux - T.onA) * T.onS * 2)), on = Math.min(.985, Math.max(.01, o)); let nl = 0, nd = 0; for (let b = 0; b < N; b++) { nl += f.L[b] * f.L[b]; nd += f.D[b] * f.D[b]; } nl = Math.sqrt(nl); nd = Math.sqrt(nd);
    if (nl < 1e-3 || (this.start && on < .5)) return this.show(); // silence says nothing, so stay
    if (on > .5 && !(this.on > .5)) this.hits++; this.on = on; const still = this.quiet > .6 || this.t - (this.fresh || -9) < .3, J = this.start ? T.st : this.quiet > .6 ? T.jumpStill : T.jump, loud = Math.min(1, nl / 4);
    this.eS.fill(-1); const fit = i => { const p = ev[i].on, q = ev[i].all; let ca = 0, cs = 0; if (on > .02 && nd) { for (let b = 0; b < N; b++) ca += p[b] * f.D[b]; ca /= nd; } for (let b = 0; b < N; b++) cs += q[b] * f.L[b]; cs /= nl; this.eA[i] = Math.exp(T.kA * (ca - .55)); this.eS[i] = Math.exp(T.kS * loud * (cs - .6)); }; // worked out only where it's needed
    if (this.Rb !== this.bar) { this.by.R = this.sum1(ev.map((_, i) => this.reach(i, false))); this.all.R = this.sum1(ev.map((_, i) => this.reach(i, true))); this.Rb = this.bar; }
    const st = this.start ? this.best : -1, a = this.by.step(ev, this.eA, this.eS, fit, on, J, this.pace, f.keys, st), b = this.all.step(ev, this.eA, this.eS, fit, on, J, this.pace, f.keys, st);
    if (a === null && b !== null) this.by.copy(this.all); this.lead = Math.max(-1, this.lead * T.keep + (a === null || b === null ? 0 : b - a));
    if (this.start && on > .5) this.start = 0; if (this.lead > (this.t - (this.fresh || -99) < 4 ? T.winStill : T.win)) { this.by.copy(this.all); this.lead = 0; this.hold = 0; } return this.show();
  }
  sum1(r) { const s = r.reduce((a, b) => a + b, 0) || 1; return Float64Array.from(r, x => x / s); }
  /* Decide what to show: forward to the next bar at once, anything else only when it's clear. */
  show() {
    const {A, S} = this.by, pb = new Float64Array(this.nb); let bi = 0, bv = 0; for (let i = 0; i < this.n; i++) { const v = A[i] + S[i]; pb[this.ev[i].m] += v; if (v > bv) { bv = v; bi = i; } } if (!(bv > 0)) return {bar:this.bar, i:this.best, sure:0};
    let mb = 0; for (let m = 1; m < this.nb; m++) if (pb[m] > pb[mb]) mb = m; const d = mb - this.bar; this.sure = pb[mb];
    if (d !== 0) { const need = d === 1 ? [.5, 1] : d > 1 ? [T.hop, T.hopN] : [.7, 3]; this.hold = this.want === mb ? this.hold + 1 : 1; this.want = mb; if (pb[mb] > need[0] && this.hold >= need[1]) { this.bar = mb; this.hold = 0; if (d < 0 || d > 1) this.log = []; } } else this.hold = 0;
    if (this.ev[bi].m === this.bar && bi !== this.best) { this.best = bi; if (this.quiet < .8) { this.log.push([this.t, this.ev[bi].sec]); while (this.log.length > 2 && this.t - this.log[0][0] > 6) this.log.shift(); const a = this.log[0], ds = this.ev[bi].sec - a[1], dt = this.t - a[0]; if (dt > 1.5 && ds > .5) this.pace = this.pace * .8 + .2 * Math.min(3.5, Math.max(.45, dt / ds)); } else this.log = [[this.t, this.ev[bi].sec]]; }
    return {bar:this.bar, i:this.best, q:this.ev[this.best].q, sure:this.sure};
  }
}
return {Listener, Keys, Tracker, moments, HOP, T};
})();
if (typeof module !== 'undefined') module.exports = Follow;
