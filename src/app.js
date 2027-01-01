(() => {
'use strict';
const $ = s => document.querySelector(s), E = Engine, esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const now = () => performance.now(), wait = ms => new Promise(r => setTimeout(r, ms));
const wide = () => innerWidth >= 700, PREVIEW = !!window.__PREVIEW; // PREVIEW: a copy shown where no piano can be reached

/* ================= storage: scores and progress stay in this browser ================= */
const Store = {
  db:null, mem:{scores:{}, progress:{}}, ok:true,
  async open() {
    try {
      this.db = await new Promise((res, rej) => { const r = indexedDB.open('barbybar', 1); r.onupgradeneeded = () => { r.result.createObjectStore('scores', {keyPath:'id'}); r.result.createObjectStore('progress', {keyPath:'id'}); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch (e) { this.ok = false; }
  },
  tx(st, mode, fn) { return new Promise((res, rej) => { const t = this.db.transaction(st, mode), r = fn(t.objectStore(st)); t.oncomplete = () => res(r && r.result); t.onerror = t.onabort = () => rej(t.error); }); },
  async all(st) { return this.db ? this.tx(st, 'readonly', s => s.getAll()) : Object.values(this.mem[st]); },
  async get(st, id) { return this.db ? this.tx(st, 'readonly', s => s.get(id)) : this.mem[st][id]; },
  async put(st, o) { if (this.db) await this.tx(st, 'readwrite', s => s.put(o)); else this.mem[st][o.id] = o; },
  async del(st, id) { if (this.db) await this.tx(st, 'readwrite', s => s.delete(id)); else delete this.mem[st][id]; }
};
const VERSION = 21; // shown on the page, so it can be read back
const defaults = {tempoClick:true, learnClick:false, clickVol:70, plain:false, hints:'always', strict:'normal', layout:'auto', size:1, perRow:null, keys:true, needRuns:2, latency:null, latP:null, touch:null, input:'all', soundOut:'phone', other:false, dimOther:true};
let set = {...defaults}; try { Object.assign(set, JSON.parse(localStorage.getItem('barbybar-settings') || '{}')); } catch (e) {}
if (set.layout !== 'line') set.layout = 'auto';
const saveSet = () => { try { localStorage.setItem('barbybar-settings', JSON.stringify(set)); } catch (e) {} };

/* ================= sound ================= */
const Sound = {
  ctx:null, buf:{}, live:new Set(), stale:false, seen:null, err:'', made:0, past:[],
  /* Phones pause or drop a page's sound when a call, another app or a locked screen gets in the way, and the
     old connection can stay silent while claiming to run. Call this from a tap: it wakes the sound, or starts it afresh. */
  start() {
    if (this.mic) return null; // never both at once: on iPhones the sound can then stay on the quiet earpiece, or stay silent
    const c0 = this.ctx; if (c0) {
      if (c0.state === 'running' && this.seen && this.seen.c === c0 && now() - this.seen.p > 600 && c0.currentTime === this.seen.t) this.stale = true;
      if (c0.state === 'closed') this.stale = true; this.seen = {c:c0, p:now(), t:c0.currentTime};
      if (this.stale && !run) { this.live.clear(); c0.onstatechange = null; try { c0.close().catch(() => {}); } catch (e) {} this.ctx = null; }
    }
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {} // plays even with the ringer off
      this.ctx = new AC({latencyHint:'interactive'}); this.stale = false; this.seen = null; this.ctx.onstatechange = () => { this.saw(); soundChanged(); }; this.made++; this.past = []; this.saw(); this.out = this.ctx.createGain(); this.out.gain.value = 1.9;
      const c = this.ctx.createDynamicsCompressor(); c.threshold.value = -14; c.knee.value = 10; c.ratio.value = 9; c.attack.value = .002; c.release.value = .15; this.out.connect(c);
      const l = this.lim = this.ctx.createDynamicsCompressor(), m = this.ctx.createGain(); l.threshold.value = -5; l.knee.value = 0; l.ratio.value = 20; l.attack.value = .001; l.release.value = .06; m.gain.value = .74; c.connect(l); l.connect(m); m.connect(this.ctx.destination); this.end = m; if (set.plain) this.simple(); // keeps a click on top of a big chord from crackling
    }
    if (this.ctx.state !== 'running') try { this.ctx.resume().catch(e => this.oops(e)); } catch (e) { this.oops(e); }
    return this.ctx;
  },
  mic:false, used:false,
  /* Let go of the sound altogether, before the microphone opens. */
  async close() { const c = this.ctx; if (!c) return; this.hush(); this.live.clear(); this.ctx = null; this.seen = null; c.onstatechange = null; try { await Promise.race([c.close(), wait(400)]); } catch (e) {} },
  saw() { this.past.push(this.ctx.state); if (this.past.length > 6) this.past.shift(); },
  oops(e) { this.err = String(e && (e.name || '') + ' ' + (e.message || e)).trim().slice(0, 140); },
  /* A bare way out with no effects, for a phone where the usual one stays silent. */
  simple() { const c = this.ctx, a = c.createGain(), b = c.createGain(), e = c.createGain(); a.gain.value = .9; b.gain.value = .8; e.gain.value = .8; a.connect(e); b.connect(e); e.connect(c.destination); this.out = a; this.lim = b; this.end = e; },
  /* How loud the metronome is, and how far the app's own piano steps back for it. Plain numbers put on each sound as it is made. */
  vol() { const x = +set.clickVol; return Number.isFinite(x) ? E.clamp(x, 0, 100) / 100 : .7; },
  back() { const v = this.vol(); return v > .5 && (Metro.src || (S && clickOn())) ? 1 - .6 * (v - .5) / .5 : 1; },
  /* True once the clock is really moving. */
  async alive() { for (let i = 0; i < 24; i++) { const c = this.ctx, t = c.currentTime; await wait(25); if (c.state === 'running' && c.currentTime > t) return true; if (i === 8 && c.state !== 'running') try { c.resume().catch(() => {}); } catch (e) {} } return false; },
  /* A struck-string tone, made on the device: stretched partials, bass rings longer. */
  tone(root) {
    if (this.buf[root]) return this.buf[root];
    const sr = 32000, f = 440 * 2 ** ((root - 69) / 12), len = Math.round(sr * E.clamp(5.2 - (root - 21) * .045, 1.1, 4.6)), b = this.ctx.createBuffer(1, len, sr), d = b.getChannelData(0);
    const B = 0.00012 * 2 ** ((root - 48) / 16), T = E.clamp(3.4 * 2 ** (-(root - 40) / 19), .22, 6), N = Math.min(18, Math.floor(sr * .46 / f));
    for (let k = 1; k <= N; k++) {
      const fk = f * k * Math.sqrt(1 + B * k * k); if (fk > sr * .47) break;
      const amp = (k === 1 ? 1 : 1 / k ** 1.25) * Math.abs(Math.sin(Math.PI * k * .128)) * 2.2, dk = Math.exp(-1 / (sr * T / (1 + .38 * (k - 1)))), dq = Math.exp(-1 / (sr * T * .16 / (1 + .3 * (k - 1))));
      for (const det of [0, .0006]) { const w = 2 * Math.PI * fk * (1 + det) / sr, c = 2 * Math.cos(w); let y1 = Math.sin(k), y2 = Math.sin(k - w), e1 = amp * .3, e2 = amp * .35;
        for (let i = 0; i < len; i++) { const y = c * y1 - y2; y2 = y1; y1 = y; d[i] += y * (e1 + e2); e1 *= dk; e2 *= dq; } }
    }
    let nz = .25; for (let i = 0; i < sr * .02; i++) { d[i] += (Math.random() * 2 - 1) * nz * .25; nz *= .992; }
    let pk = 0; for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(d[i])); const at = sr * .002, rl = sr * .15;
    for (let i = 0; i < len; i++) d[i] *= .6 / pk * Math.min(1, i / at) * Math.min(1, (len - i) / rl);
    return this.buf[root] = b;
  },
  note(midi, vel, t, off) {
    const c = this.ctx; if (!c) return; const root = 21 + 3 * Math.round((midi - 21) / 3), s = c.createBufferSource(); s.buffer = this.tone(root); s.playbackRate.value = 2 ** ((midi - root) / 12);
    const g = c.createGain(), lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = E.clamp(500 + vel * vel * .75 + midi * 14, 700, 13000); lp.Q.value = .3;
    const v = (.08 + .55 * (vel / 127) ** 1.7) * this.back(); g.gain.setValueAtTime(v, t); s.connect(lp); lp.connect(g); g.connect(this.out); s.start(t);
    const h = {s, g, end:x => { g.gain.cancelScheduledValues(x); g.gain.setValueAtTime(v, x); g.gain.setTargetAtTime(0, x, .07); try { s.stop(x + .5); } catch (e) {} }};
    if (off !== undefined) h.end(Math.max(off, t + .03)); this.live.add(h); s.onended = () => this.live.delete(h); return h;
  },
  /* The metronome: the first beat of the bar rings more than an octave above the others. */
  tick(t, down) { const c = this.ctx, o = c.createOscillator(), g = c.createGain(), v = Math.max(.002, (down ? .8 : .7) * 2.4 * this.vol() ** 1.6), d = down ? .16 : .09; o.type = 'triangle'; o.frequency.value = down ? 2200 : 1000; g.gain.setValueAtTime(v, t); g.gain.setValueAtTime(v, t + .012); g.gain.exponentialRampToValueAtTime(.001, t + d); o.connect(g); g.connect(this.lim); o.start(t); o.stop(t + d + .01); const h = {s:o, g}; this.live.add(h); o.onended = () => this.live.delete(h); return h; },
  hush() { const c = this.ctx; if (!c) return; for (const h of this.live) { try { h.g.gain.cancelScheduledValues(0); h.g.gain.setTargetAtTime(0, c.currentTime, .03); h.s.stop(c.currentTime + .15); } catch (e) {} } this.live.clear(); },
  lag() { return this.ctx ? (this.ctx.outputLatency || this.ctx.baseLatency || 0) * 1000 : 0; }
};

/* A second way to be heard. Once the microphone has been open, some iPhones leave a page's own sound running but silent until the browser
   is closed, while their ordinary audio player still works. So from then on the music and the clicks are made as a recording and played by it.
   The mark lasts as long as that silence can: until the browser is closed. */
const Player = {
  el:null, url:null, id:null, pings:{}, rate:32000,
  on() { try { return sessionStorage.getItem('barbybar-player') === '1'; } catch (e) { return !!this.mark; } },
  use(v) { this.mark = v; try { v ? sessionStorage.setItem('barbybar-player', '1') : sessionStorage.removeItem('barbybar-player'); } catch (e) {} },
  /* Straight from a tap: a player that has been started by one may be started again later without. */
  wake() { try { if (navigator.audioSession && !Sound.mic) navigator.audioSession.type = 'playback'; } catch (e) {} if (!this.el) { this.el = new Audio(); this.el.preload = 'auto'; } if (this.id) return; this.el.muted = false; this.el.loop = false; this.el.src = URL.createObjectURL(this.wav(new Float32Array(800), 8000)); this.el.play().catch(() => {}); },
  wav(d, sr) { const n = d.length, b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0))); w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true); const o = new Int16Array(b, 44); for (let i = 0; i < n; i++) o[i] = Math.max(-1, Math.min(1, d[i])) * 32767; return new Blob([b], {type:'audio/wav'}); },
  /* The same notes and clicks as always, worked out ahead of time instead of live. */
  async make(len, fill) {
    const OC = window.OfflineAudioContext || window.webkitOfflineAudioContext, c = new OC(1, Math.ceil(len * this.rate), this.rate), o = Object.create(Sound); o.ctx = c; o.live = new Set(); o.out = c.createGain(); o.out.gain.value = 1.9;
    const a = c.createDynamicsCompressor(), l = o.lim = c.createDynamicsCompressor(), m = c.createGain(); a.threshold.value = -14; a.knee.value = 10; a.ratio.value = 9; a.attack.value = .002; a.release.value = .15; l.threshold.value = -5; l.knee.value = 0; l.ratio.value = 20; l.attack.value = .001; l.release.value = .06; m.gain.value = .74; o.out.connect(a); a.connect(l); l.connect(m); m.connect(c.destination);
    await fill(o); return (await c.startRendering()).getChannelData(0);
  },
  /* Play it, and answer once it's really moving. */
  async play(d, {loop = false, from = 0, sr = this.rate} = {}) {
    const id = this.id = {}, el = this.el, blob = this.wav(d, sr), go = async src => { el.src = src; el.loop = loop; if (from) el.currentTime = from; await el.play(); }; if (this.url) URL.revokeObjectURL(this.url); this.url = URL.createObjectURL(blob);
    try { await go(this.url); } catch (e) { if (this.id !== id) return false; Sound.oops(e); try { await go(await new Promise((ok, no) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = no; f.readAsDataURL(blob); })); } catch (e) { Sound.oops(e); if (this.id === id) this.id = null; return false; } }
    for (let i = 0; i < 40 && this.id === id; i++) { if (el.currentTime > from + .001) { this.t0 = null; this.time(); el.onpause = () => { if (this.id === id && !el.ended) playerStopped(); }; return true; } await wait(25); } if (this.id === id) this.stop(); return false;
  },
  /* Seconds into the recording. A phone's own answer comes in steps, so this runs on the page's clock and is checked against it. */
  time() { const t = now(), x = t - this.el.currentTime * 1000; if (this.t0 === null || Math.abs(x - this.t0) > 90) this.t0 = x; else if (x < this.t0) this.t0 = x; else this.t0 += (x - this.t0) * .01; return this.el.ended ? this.el.duration : (t - this.t0) / 1000; },
  stop() { this.id = null; const el = this.el; if (!el) return; el.onpause = null; try { el.pause(); } catch (e) {} },
  /* One note or click, now. */
  ping(key, make) { const p = this.pings[key] = this.pings[key] || make(); try { const a = new Audio(p); a.volume = 1; a.play().catch(() => {}); return {end:() => { let n = 5; const f = setInterval(() => { if (--n > 0) try { a.volume = n / 5; } catch (e) {} if (n <= 0) { clearInterval(f); a.pause(); } }, 25); }}; } catch (e) { return null; } },
  note(m, vel) { const root = 21 + 3 * Math.round((m - 21) / 3), v = Math.ceil(vel / 32) * 32; return this.ping(m + '/' + v, () => { const b = Sound.tone.call(Object.create(Sound, {ctx:{value:{createBuffer:(c, n, sr) => new AudioBuffer({numberOfChannels:c, length:n, sampleRate:sr})}}}), root).getChannelData(0), n = Math.min(b.length, 64000), d = new Float32Array(n), g = 1.4 * (.08 + .55 * (v / 127) ** 1.7); for (let i = 0; i < n; i++) d[i] = b[i] * g * Math.min(1, (n - i) / 8000); return URL.createObjectURL(this.wav(d, Math.round(32000 * 2 ** ((m - root) / 12)))); }); },
  click(down) { const sr = 16000, n = Math.round(sr * (down ? .17 : .1)), d = new Float32Array(n), v = Math.min(.95, (down ? .8 : .7) * 1.35 * Sound.vol() ** 1.6), f = down ? 2200 : 1000; for (let i = 0; i < n; i++) { const p = (i * f / sr) % 1; d[i] = (1 - 4 * Math.abs(p - .5)) * -v * Math.min(1, i / 8) * Math.exp(-Math.max(0, i / sr - .012) * (down ? 45 : 75)); } return d; },
  /* The metronome alone: whole bars of clicks, going round. */
  async metro(w) { const sr = 16000, beat = w.beat * 100 / S.tempo, bar = beat * w.beats, bars = Math.max(1, Math.round(60 / bar)), n = Math.round(bar * bars * sr), d = new Float32Array(n), a = this.click(true), b = this.click(false); for (let i = 0; i < bars * w.beats; i++) { const x = i % w.beats ? b : a, o = Math.round(i * beat * sr); for (let j = 0; j < x.length && o + j < n; j++) d[o + j] += x[j]; } return this.play(d, {loop:true, sr}); }
};
function playerStopped() { const r = run; Player.stop(); if (Metro.src && !r) { Metro.stop(); if (panelKind === 'tempo') tempoSync(); } else if (r && r.kind === 'learn') Metro.stop(); else if (r) { halt(); ready(); say('Your phone paused the sound. Tap ' + (S.stage === 'listen' ? 'Play' : 'Start') + ' to go again.'); } }

/* ================= MIDI ================= */
const Midi = {
  acc:null, state:'none', name:'', heard:new Set(), recent:[], last:{}, log:[], listeners:new Set(),
  got:0, notes:0, raw:[], changes:0, asked:0, auto:true, hooked:new WeakMap(), awake:new WeakSet(), err:'',
  async connect(quiet, again) {
    if (!navigator.requestMIDIAccess) { this.state = 'unsupported'; ui(); return; }
    if (this.acc && !again) { this.scan(); return; }
    const t0 = now(); try {
      this.asked++; const acc = await navigator.requestMIDIAccess({sysex:false}), old = this.acc; if (again === 'auto' && now() - t0 > 700) this.auto = false; // it stopped to ask, so don't do that again unasked
      if (old && old !== acc) { old.onstatechange = null; old.inputs.forEach(i => { if (![...this.ports(acc)].includes(i)) this.unhook(i); }); }
      this.acc = acc; acc.onstatechange = () => { this.changes++; if (!this.scanning) { this.scanning = true; try { this.scan(); } finally { this.scanning = false; } } }; this.scan(); setTimeout(() => this.scan(), 1500);
    } catch (e) { this.err = String(e && (e.name || e.message) || e).slice(0, 80); if (again === 'auto') this.auto = false; if (this.acc) { this.scan(); return; } this.state = 'denied'; if (!quiet) toast('This browser didn\'t allow MIDI. Allow it in the browser\'s settings for this page, then try again.'); ui(); }
  },
  /* Some browsers only list what was plugged in when the page asked, so ask afresh when the piano may have just arrived. */
  refresh(why) { if (this.state === 'on' || this.busy || !navigator.requestMIDIAccess || (why === 'auto' && (!this.acc || !this.auto))) return Promise.resolve(); this.busy = true; return this.connect(true, why || 'asked').finally(() => { this.busy = false; }); },
  ports(acc) { const o = []; if (acc) acc.inputs.forEach(i => o.push(i)); return o; },
  inputs() { return this.ports(this.acc).filter(i => i.state !== 'disconnected' || this.awake.has(i)); },
  outputs() { const o = []; if (this.acc) this.acc.outputs.forEach(i => { if (i.state !== 'disconnected') o.push(i); }); return o; },
  builtIn:i => /midiweb|session|network|through|bluetooth|idam|virtual/i.test(i.name || ''),
  /* Each port is hooked up once: setting it again and again makes some browsers close and reopen it. */
  hook(i) { if (this.hooked.has(i)) return; const f = e => this.msg(i, e); this.hooked.set(i, f); try { i.onmidimessage = f; } catch (e) { this.err = 'port: ' + e; } try { if (i.addEventListener) i.addEventListener('midimessage', f); } catch (e) {} try { const p = i.open && i.open(); if (p && p.catch) p.catch(e => { this.err = 'open: ' + (e && e.name || e); }); } catch (e) { this.err = 'open: ' + e; } },
  unhook(i) { const f = this.hooked.get(i); if (!f) return; this.hooked.delete(i); try { i.onmidimessage = null; } catch (e) {} try { i.removeEventListener('midimessage', f); } catch (e) {} },
  scan() {
    const all = this.ports(this.acc); all.forEach(i => this.hook(i)); const ins = this.inputs();
    // Phones and computers list built-in ports with nothing plugged in, so a port counts as a piano only once it plays a note.
    const was = this.state, played = ins.filter(i => this.heard.has(i.id)), found = ins.filter(i => !this.builtIn(i)); for (const id of [...this.heard]) if (!ins.some(i => i.id === id)) this.heard.delete(id);
    this.state = played.length ? 'on' : found.length ? 'found' : ins.length ? 'listed' : 'empty'; this.name = (played[0] || found[0] || {}).name || '';
    if (was === 'on' && this.state !== 'on') toast('Your piano disconnected. Check the cable.'); ui(); if (panelKind === 'midi' && was !== this.state) midiPanel(true);
  },
  /* One event can carry several messages, with clock ticks in between, or leave out a repeated first byte. */
  msg(inp, e) {
    const d = Array.from(e.data || []); if (!d.length) return; const n = now(), key = d.join() + '|' + e.timeStamp + '|' + inp.id; if (e === this.lastEv || (key === this.lastKey && (e.timeStamp || n - this.lastAt < 30))) return; this.lastEv = e; this.lastKey = key; this.lastAt = n; // heard twice, by both ways of listening
    this.got++; if (d.some(b => b < 0xF8)) { this.raw.unshift(d.slice(0, 9).map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ') + (d.length > 9 ? ' …' : '')); this.raw.length = Math.min(this.raw.length, 3); }
    if (panelKind === 'midi' && !this.show) this.show = setTimeout(() => { this.show = 0; const r = $('#midirep'); if (r) r.textContent = this.report(); }, 250);
    let t = e.timeStamp || e.receivedTime || n; if (!(n - t > -20 && n - t < 1500)) t = n;
    let st = 0, a = []; for (const b of d) { if (b >= 0xF8) continue; if (b >= 0x80) { st = b; a = []; continue; } if (!st) st = this.run && this.run[inp.id] || 0; if (!st || st >= 0xF0) continue; a.push(b); const need = (st & 0xE0) === 0xC0 ? 1 : 2; if (a.length === need) { this.one(inp, st & 0xF0, a[0], a[1], t, n); a = []; } }
    if (st >= 0x80 && st < 0xF0) (this.run = this.run || {})[inp.id] = st;
  },
  one(inp, cmd, k, v, t, n) {
    if (set.input !== 'all' && inp.id !== set.input && this.inputs().some(i => i.id === set.input)) { if (cmd !== 0x90 || !v || this.heard.has(set.input)) return; set.input = 'all'; saveSet(); } // the chosen port has never played, and this one does
    if (cmd === 0x90 && v > 0) {
      const l = this.last[k]; if (l && l.id !== inp.id && t - l.t < 12) return; this.last[k] = {t, id:inp.id}; // some pianos send on two ports
      this.notes++; if (inp.state === 'disconnected') this.awake.add(inp); /* it plays, whatever its label says */ if (!this.heard.has(inp.id)) { this.heard.add(inp.id); this.scan(); }
      this.log.unshift({m:k, v, lag:n - t}); this.log.length = Math.min(this.log.length, 5); noteOn(k, v, t, 'midi');
    } else if (cmd === 0x80 || cmd === 0x90) noteOff(k, 'midi');
  },
  report() { return [`Version ${VERSION}`, `MIDI: ${this.state}, asked ${this.asked}x, changes ${this.changes}`, ...this.ports(this.acc).map(i => `Port: ${i.name || 'unnamed'}${i.manufacturer ? ' (' + i.manufacturer + ')' : ''}, ${i.state || '?'}, ${i.connection || '?'}`), `Arrived: ${this.got} messages, ${this.notes} notes`, `Latest: ${this.raw.join(' | ') || 'none'}`, `Listening to: ${set.input === 'all' ? 'everything' : 'one chosen port'}`, `MIDI error: ${this.err || 'none'}`].join('\n'); },
  /* Where examples go when set to play through the piano: only a port that belongs to a piano we have heard. */
  out() { if (set.soundOut !== 'piano' || this.state !== 'on') return null; const key = n => (n || '').toLowerCase().replace(/\b(in|out|input|output|port|midi|usb|\d+)\b/g, '').replace(/[^a-z0-9]/g, ''); const k = this.inputs().filter(i => this.heard.has(i.id)).map(i => key(i.name)); return this.outputs().find(o => k.includes(key(o.name))) || null; },
  hush() { for (const o of this.outputs()) { try { if (o.clear) o.clear(); } catch (e) {} if (this.sent) for (const m of this.sent) try { o.send([0x80, m, 0]); } catch (e) {} try { o.send([0xB0, 64, 0]); o.send([0xB0, 123, 0]); } catch (e) {} } this.sent = null; }
};

addEventListener('error', e => Sound.oops(e.error || e.message)); addEventListener('unhandledrejection', e => Sound.oops(e.reason));

/* ================= practice state ================= */
let S = null;       // open score: {rec, score, prog, passages, pi, from, to, stage, hand, tempo, loop, osmd}
let run = null;     // what is happening now: {kind:'listen'|'learn'|'perform', ...}
let result = null;
const STAGES = [['listen','Listen'],['R','Right'],['L','Left'],['B','Together'],['T','In time']];

function ui() {
  room();
  const on = Midi.state === 'on', found = Midi.state === 'found', listed = found || Midi.state === 'listed';
  document.querySelectorAll('.midi').forEach(b => { b.classList.toggle('on', on); b.classList.toggle('listed', listed); b.querySelector('span').textContent = on ? (b.closest('.top') ? 'Piano' : 'Piano connected') : found ? 'Press a key' : listed ? 'No piano yet' : 'No piano'; b.setAttribute('aria-label', on ? 'Piano connected: ' + Midi.name : found ? 'Found ' + Midi.name + '. Press a key on it.' : listed ? 'No piano heard yet. Press a key on it.' : 'No piano connected'); });
  if (panelKind === 'midi') midiPanel(true);
  if (!$('#library').hidden) { const n = $('#lib-notice'); if (n) n.outerHTML = midiNotice(); }
}
const midiNotice = () => Midi.state === 'on' ? '<div id="lib-notice" hidden></div>' : `<div id="lib-notice" class="notice"><b>${midiHead()}</b>${midiHelp()}</div>`;
const midiHead = () => Midi.state === 'on' ? 'Piano connected' : Midi.state === 'found' ? esc(Midi.name) + ' found' : Midi.state === 'listed' ? 'No piano heard yet' : 'No piano connected';
function midiHelp() {
  if (PREVIEW) return 'This is a preview that can\'t reach a piano. Use the on-screen keys to try it.';
  if (Midi.state === 'unsupported') return /iPhone|iPad|Macintosh.*Mobile/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 ? 'Safari and Chrome on iPhone can\'t hear a MIDI piano. Open this page in the free MIDIWeb Browser app. You can still try everything with the on-screen keys.' : 'This browser can\'t hear a MIDI piano. Open this page in Chrome or Edge. You can still try everything with the on-screen keys.';
  if (Midi.state === 'denied') return 'MIDI is blocked for this page. Allow it in the browser\'s settings, then reload.';
  if (Midi.state === 'found') return 'Press any key on it to finish connecting.';
  if (Midi.state === 'listed') return 'Plug your piano in, turn it on and press any key. It shows as connected once I hear a note.';
  return 'Turn the piano on and plug its USB cable in. Until then you can use the on-screen keys.';
}
let toastT; function toast(m, ms = 3600) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }
const say = h => { $('#say').innerHTML = h; };

/* ================= library ================= */
async function showLibrary() {
  halt(); closePanel(); S = null; result = null; $('#practice').hidden = true; $('#library').hidden = false;
  const recs = (await Store.all('scores')).sort((a, b) => (b.opened || b.added) - (a.opened || a.added)), progs = Object.fromEntries((await Store.all('progress')).map(p => [p.id, p]));
  $('#lib-list').innerHTML = midiNotice() + (Store.ok ? '' : '<div class="notice"><b>Nothing will be saved</b>This browser is blocking storage for this page, so scores and progress are lost when you close it.</div>') +
    (recs.length ? recs.map(r => { const p = progs[r.id] || {bars:{}}; const lv = Array.from({length:r.bars}, (_, i) => barLevel(p.bars[i], (r.hands || [])[i])); const done = lv.filter(x => x >= 3).length;
      return `<div class="lib-item"><button class="lib-open" data-open="${esc(r.id)}"><b>${esc(r.title)}</b><span>${r.bars} bars${done ? ` · ${done} learned` : ''}</span><div class="strip">${lv.map(x => `<i class="m${x}" ${x ? '' : 'style="background:var(--m0)"'}></i>`).join('')}</div></button><button class="icon" data-del="${esc(r.id)}" aria-label="Remove ${esc(r.title)}"><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg></button></div>`; }).join('')
      : '<p class="quiet" style="margin-bottom:14px">No scores yet. Add one of yours, or start with the short example.</p><button class="btn" data-act="demo">Try the example</button>');
}
/* Ways in. PDF and photo conversion can be added here later as another entry that returns MusicXML. */
const importers = [
  {test:(n, u8) => (u8[0] === 0x50 && u8[1] === 0x4B) || /<score-(partwise|timewise)/.test(new TextDecoder().decode(u8.subarray(0, 6000)).replace(/\0/g, '')), read:buf => E.readScoreFile(buf)},
];
async function addFile(file) {
  const buf = await file.arrayBuffer(), u8 = new Uint8Array(buf); const name = file.name || 'score';
  if (/^\s*\{/.test(new TextDecoder().decode(u8.subarray(0, 50)))) return restore(new TextDecoder().decode(u8));
  const im = importers.find(i => i.test(name, u8));
  if (!im) {
    if (u8[0] === 0x25 && u8[1] === 0x50 || /^image\//.test(file.type)) throw new Error('PDFs and photos can\'t be opened yet. Use the MusicXML version of this score.');
    if (u8[0] === 0x4D && u8[1] === 0x54) throw new Error('That is a MIDI file, which has no notation. Use the MusicXML version.');
    throw new Error(`${name} isn't a MusicXML score.`);
  }
  return addXml(await im.read(buf), name.replace(/\.(musicxml|mxl|xml)$/i, ''));
}
async function addXml(xml, name) {
  const sc = E.parseScore(xml); if (!sc.notes.length) throw new Error('This score has no notes in it.');
  let h = 5381; for (let i = 0; i < xml.length; i++) h = (h * 33 ^ xml.charCodeAt(i)) >>> 0;
  const id = 's' + h.toString(36) + xml.length.toString(36), old = await Store.get('scores', id);
  const hands = sc.measures.map(() => 0); sc.notes.forEach(n => { hands[n.m] |= n.hand === 'R' ? 1 : n.hand === 'L' ? 2 : 3; });
  await Store.put('scores', {id, title:sc.title === 'Untitled' ? name : sc.title, bars:sc.measures.length, hands, xml, added:old ? old.added : Date.now(), opened:Date.now()});
  return id;
}
async function backup() {
  const data = JSON.stringify({app:'barbybar', v:1, date:new Date().toISOString(), scores:await Store.all('scores'), progress:await Store.all('progress'), settings:set});
  const f = new File([data], 'bar-by-bar-backup.json', {type:'application/json'});
  if (navigator.canShare && navigator.canShare({files:[f]}) && navigator.maxTouchPoints > 1) { try { await navigator.share({files:[f]}); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 9000);
}
async function restore(text) {
  let d; try { d = JSON.parse(text); } catch (e) { throw new Error('That backup file is damaged.'); } if (d.app !== 'barbybar') throw new Error('That isn\'t a Bar by Bar backup.');
  for (const s of d.scores || []) if (typeof s.xml === 'string') { E.parseScore(s.xml); await Store.put('scores', s); } for (const p of d.progress || []) await Store.put('progress', p); toast(`Restored ${(d.scores || []).length} scores and your progress.`); return null;
}

/* ================= progress ================= */
function barLevel(b, hands) { // 0 nothing, 1 one hand, 2 both hands apart or together, 3 clean in time but slower, 4 learned
  if (!b) return 0; if (b.known) return 4; if (b.T) return 3; const need = hands || 3, got = (b.R ? 1 : 0) | (b.L ? 2 : 0); return b.B || (need === 3 && got === 3) ? 2 : got ? 1 : 0;
}
const lv = i => barLevel(S.prog.bars[i], S.rec.hands[i]);
const pkey = (f, t) => f + '-' + t;
const passDone = (f, t) => { const p = S.prog.pass[pkey(f, t)] || {}; return {...p, T:p.known}; }; // In time is done once the passage is learned
const handIn = h => { for (let i = S.from; i <= S.to; i++) if (S.rec.hands[i] & (h === 'R' ? 1 : 2)) return true; return false; };
const stageOn = s => s === 'R' || s === 'L' ? handIn(s) : s === 'B' ? handIn('R') && handIn('L') : true;
const saveProg = () => Store.put('progress', S.prog).catch(() => {});
function markDone(stage, val = 1) {
  const k = pkey(S.from, S.to), p = S.prog.pass[k] = S.prog.pass[k] || {}; p[stage] = stage === 'T' ? Math.max(p.T || 0, val) : val;
  if (stage !== 'listen') for (let i = S.from; i <= S.to; i++) { const b = S.prog.bars[i] = S.prog.bars[i] || {}; b[stage] = stage === 'T' ? Math.max(b.T || 0, val) : 1; }
  saveProg();
}

/* Learned: the right notes in time, both hands, start to finish at the written speed, a set number of runs in a row. */
const fullBpm = () => Math.round(written().bpm), atFull = () => bpm() >= fullBpm(), runsNeeded = () => E.clamp(+set.needRuns || 2, 1, 3), streak = () => (S.prog.pass[pkey(S.from, S.to)] || {}).streak || 0;
function judge(g, whole) { // whole: both hands, not stopped early
  g.slips = g.missed.length + g.wrong.length + g.extra.length; g.allowed = Math.floor(g.need * .02); g.notesOk = g.slips <= g.allowed; g.timeOk = g.timed < 3 || g.inTime >= g.timed * .9; g.clean = whole && g.notesOk && g.timeOk; g.full = atFull(); g.goal = runsNeeded();
  if (!whole) return; const k = pkey(S.from, S.to), p = S.prog.pass[k] = S.prog.pass[k] || {}, had = !!p.known;
  if (g.full) p.streak = g.clean ? Math.min(g.goal, (p.streak || 0) + 1) : 0; g.streak = p.streak || 0; // slower runs are practice and don't break the row
  if (g.clean) markDone('T', pct()); if (g.clean && g.full && p.streak >= g.goal && !had) { p.known = Date.now(); g.learned = true; for (let i = S.from; i <= S.to; i++) (S.prog.bars[i] = S.prog.bars[i] || {}).known = 1; } g.known = !!p.known; saveProg();
}
const goalSay = () => { const n = runsNeeded(), k = Math.min(streak(), n); return passDone(S.from, S.to).known ? 'You\'ve learned this one. Play it again any time.' : `Learned after ${n === 1 ? 'one clean run' : n + ' clean runs in a row'} at ${fullBpm()} bpm${k ? `. You have ${k}` : ''}.`; };

/* ================= opening a score ================= */
async function openScore(id, back) {
  const rec = await Store.get('scores', id); if (!rec) return; if (!back) { Sound.start(); Midi.connect(true); }
  $('#library').hidden = true; $('#practice').hidden = false; $('#title').textContent = rec.title; say('Opening…'); $('#sheet').innerHTML = ''; await wait(30);
  const score = E.parseScore(rec.xml), prog = (await Store.get('progress', id)) || {id, bars:{}, pass:{}, runs:[], tempo:70};
  S = {rec, score, prog, tempo:prog.tempo || 70, loop:false, hand:'B', stage:'listen', osmd:null, cache:{}};
  const plan = PLANS.find(p => p.bars === score.measures.length && p.name.test(rec.title));
  S.phrases = plan && readPassages(plan.list).out || prog.phrases || (prog.phrases = E.smartPassages(score)); S.passages = prog.passages || S.phrases; S.pi = E.clamp(prog.pi || 0, 0, S.passages.length - 1);
  rec.opened = Date.now(); Store.put('scores', rec).catch(() => {});
  const {OpenSheetMusicDisplay} = opensheetmusicdisplay;
  S.osmd = new OpenSheetMusicDisplay('osmd-host', {backend:'svg', autoResize:false, drawTitle:false, drawSubtitle:false, drawComposer:false, drawLyricist:false, drawCredits:false, drawPartNames:false, drawPartAbbreviations:false, drawMeasureNumbers:true, autoBeam:!/<beam[ >]/.test(rec.xml), measureNumberInterval:1, followCursor:false});
  await S.osmd.load(score.engraveXml);
  if (score.notices.length) toast(score.notices.join(' '), 5000);
  if (back && back.t < score.measures.length) await setRange(back.f, back.t, back.stage); else await goPassage(S.pi, true);
}
async function goPassage(i, first) {
  S.pi = E.clamp(i, 0, S.passages.length - 1); const p = S.passages[S.pi]; S.custom = false; S.prog.pi = S.pi; if (!first) saveProg();
  await setRange(p[0], p[1]);
}
/* A drill loops a few bars until they come out clean twice in a row at the speed you're playing, then hands you back the passage it came from. */
async function drill(a, b) { Sound.start(); const home = S.drill ? S.drill.home : [S.from, S.to]; await setRange(a, b, 'T'); S.drill = {home, row:0, bpm:bpm()}; S.loop = true; refresh(); await startPerform(); }
async function drillBack() { const [a, b] = S.drill.home; await setRange(a, b, 'T'); }
async function setRange(f, t, stage) {
  if (S.drill) { S.drill = false; S.loop = false; }
  halt(); result = null; S.next = null; closePanel(); S.from = f; S.to = t; const at = S.passages.findIndex(p => p[0] === f && p[1] === t); S.custom = at < 0; if (at >= 0) S.pi = at;
  S.stage = stage || STAGES.map(s => s[0]).find(s => stageOn(s) && !passDone(f, t)[s]) || 'T'; S.hand = 'B';
  await draw(); refresh(); buildKeys(); ready();
}
const label = i => S.score.measures[i].label;
const rangeName = (f, t) => f === t ? `Bar ${label(f)}` : `Bars ${label(f)}–${label(t)}`;
/* The speed is kept as a share of the written one, and shown in the note value the score itself counts in. */
const written = () => E.written(S.score, S.from), bpm = () => Math.round(written().bpm * S.tempo / 100), pct = () => Math.round(S.tempo);
const bpmMin = () => Math.max(10, Math.ceil(written().bpm * .25)), bpmMax = () => Math.max(bpmMin() + 1, Math.floor(written().bpm * 2));
const setBpm = v => setTempo(E.clamp(Math.round(v), bpmMin(), bpmMax()) / written().bpm * 100);
const learning = () => S.stage === 'R' || S.stage === 'L' || S.stage === 'B', clickOn = () => learning() ? set.learnClick : set.tempoClick;
function refresh() {
  if (!S) return; $('#where b').textContent = rangeName(S.from, S.to); $('#where span').textContent = S.custom ? 'your own range' : `${S.pi + 1} of ${S.passages.length}`;
  $('#where').classList.toggle('own', S.custom); const d = passDone(S.from, S.to);
  $('#path').innerHTML = STAGES.map(([k, n]) => `<li><button data-stage="${k}" class="${d[k] ? 'done' : ''} ${S.stage === k ? 'cur-stage' : ''}" ${stageOn(k) ? '' : 'disabled'} ${S.stage === k ? 'aria-current="step"' : ''} aria-label="${n}${d[k] ? ', done' : ''}">${n}</button></li>`).join('');
  $('#tempo b').textContent = bpm(); $('#tempo span').textContent = 'bpm'; $('#tempo').setAttribute('aria-label', `Speed: ${bpm()} beats a minute, ${pct()}% of the written speed`);
  $('#t-loop').setAttribute('aria-pressed', S.loop); $('#t-click').setAttribute('aria-pressed', clickOn());
  const g = $('#go'); g.textContent = run ? 'Stop' : S.next === 'stage' ? 'Next: ' + nextStageName() : S.next === 'passage' ? 'Next passage' : S.stage === 'listen' ? 'Play' : 'Start';
  room(); if (S.osmd) dimHands();
}
const nextStage = () => { const k = STAGES.map(s => s[0]); for (let i = k.indexOf(S.stage) + 1; i < k.length; i++) if (stageOn(k[i])) return k[i]; return null; };
const nextStageName = () => STAGES.find(s => s[0] === nextStage())[1].toLowerCase();
function ready() {
  S.next = null; clearMarks(); const h = S.stage;
  const T = {listen:'Hear it first, then learn each hand.', R:'<span class="r">Right hand.</span> I wait until you find each note.', L:'<span class="l">Left hand.</span> I wait until you find each note.', B:'Both hands. I still wait for you.', T:S.hand === 'B' ? goalSay() : `Play along, ${S.hand === 'R' ? 'right' : 'left'} hand only.`};
  say(T[h]); refresh(); const st = E.stepsOf(E.slice(S.score, S.from, S.to, activeHand())); if (st[0]) { cursorAt(st[0].q, true); if (S.stage !== 'listen') hintKeys(st[0].notes); }
}
const activeHand = () => S.stage === 'R' || S.stage === 'L' ? S.stage : S.stage === 'B' ? 'B' : S.hand;
async function setStage(k) { halt(); closePanel(); result = null; S.next = null; S.stage = k; if (k !== 'T' && k !== 'listen') S.hand = 'B'; refresh(); ready(); }

/* ================= notation ================= */
const layoutMode = () => set.layout === 'line' ? 'line' : 'page';
/* Bars in each row: 3 unless chosen, or 4 on a wide computer window. */
const perRow = () => E.clamp(+set.perRow || (innerWidth >= 1000 && Math.min(innerWidth, innerHeight) > 700 ? 4 : 3), 1, 6);
const READABLE = .66, LARGEST = 1.15; // below the first the notes are too small to read at the piano, above the second they only waste room. A number picked by hand may go smaller
/* Leave room for two rows while playing, where the screen has it. */
function largest() { const p = $('#practice'), on = p.classList.contains('playing'); p.classList.add('playing'); const h = $('#stage').clientHeight; if (!on) p.classList.remove('playing'); return Math.round(E.clamp(h / 470, .8, LARGEST) * 20) / 20; }
/* Share the bars out into rows: as many as asked for, fewer where they are so full that the notes would get too small. */
function planRows(W, want, most) {
  const ML = S.osmd.GraphicSheet.MeasureList, need = m => Math.max(60, ...(ML[m] || []).map(x => x ? x.minimumStaffEntriesWidth * 10 : 0)) * 1.1 + 6, M = S.score.measures;
  const lead = m => 50 + Math.abs(M[m].fifths || 0) * 10 + (m === S.from || (m && (M[m].beats !== M[m-1].beats || M[m].beatType !== M[m-1].beatType)) ? 24 : 0), rows = [];
  for (let a = S.from; a <= S.to;) {
    let n = Math.min(want, S.to - a + 1), z = 0, sum = 0; const fit = k => { sum = lead(a); for (let i = 0; i < k; i++) sum += need(a + i); return (W - 4) / (sum + 28); };
    const full = n === want; z = fit(n); while (n > 1 && z < (set.perRow ? .45 : READABLE)) z = fit(--n);
    if (!full && rows.length && rows[rows.length-1].n >= n) z = Math.min(z, rows[rows.length-1].z); // a short last row keeps the size of the one before
    rows.push({a, b:a + n - 1, n, z:Math.min(most, z), short:!full && n < want}); a += n;
  }
  // Neighbouring rows of much the same size are drawn together, all at the smallest of them.
  const out = []; for (const r of rows) { const g = out[out.length-1]; if (g && g.n === r.n && !g.short && r.b - g.a < 12 && Math.min(g.z, r.z) / Math.max(g.big, r.z) > .82) { g.b = r.b; g.z = Math.min(g.z, r.z); g.big = Math.max(g.big, r.z); } else if (g && r.short && r.n < g.n && !g.short && r.b - g.a < 12 && r.z >= g.z) { g.b = r.b; g.short = true; } else out.push({...r, big:r.z}); }
  return out;
}
let drawKey = '', drawing = Promise.resolve();
async function draw() { const k = drawing.then(() => drawNow()); drawing = k.catch(e => { console.error(e); }); return k; }
async function drawNow() {
  if (!S) return; const mode = layoutMode(), sheet = $('#sheet'), paper = $('#paper'), st = $('#stage'), W = st.clientWidth, H = st.clientHeight, want = perRow(), most = largest();
  const key = [S.rec.id, S.from, S.to, mode, W, mode === 'line' ? H + '|' + set.size : [want, most, set.perRow ? 'picked' : '']].join(); if (key === drawKey && sheet.firstChild) return; drawKey = key;
  sheet.innerHTML = ''; S.map = new Map(); S.chunks = []; const o = S.osmd, host = $('#osmd-host'), S0 = S, plan = [];
  if (mode === 'line') { const zoom = E.clamp(H / 400, .62, 1.05) * +set.size; for (let a = S.from; a <= S.to;) { let b = Math.min(S.to, a + 7); if (S.to - b < 3) b = S.to; plan.push({a, b, z:zoom}); a = b + 1; } }
  else { if (!S.sized) { render(o, host, {el:document.createElement('div'), a:S.from, b:S.from, dry:true}, 'line', W, 1); S.sized = true; } plan.push(...planRows(W, want, most)); }
  for (const p of plan) {
    if (p !== plan[0]) { if (plan.length > 2) say(`Setting out bar ${label(p.a)} of ${label(S.to)}…`); await wait(0); if (S !== S0 || drawKey !== key) return; }
    const c = document.createElement('div'); c.className = 'chunk'; sheet.appendChild(c); const ch = {el:c, a:p.a, b:p.b, n:p.n, zoom:p.z, short:p.short}; S.chunks.push(ch);
    for (let t = 0; t < 5; t++) { render(o, host, ch, mode, W, ch.zoom); if (mode === 'line' || rowsRight(ch, W)) break; ch.zoom *= .93; } // the estimate can be a little off
  }
  paper.className = mode; S.mode = mode; paper.scrollLeft = 0; paper.scrollTop = 0;
  for (const ch of S.chunks) locate(ch);
  S.times = null; S.overlaySteps = null; S.at = null; dimHands();
}
/* The rows came out with the number of bars asked for, inside the page. */
function rowsRight(ch, W) { const p = S.osmd.GraphicSheet.MusicPages[0], sys = p ? p.MusicSystems : []; const want = Math.ceil((ch.b - ch.a + 1) / ch.n); ch.rows = sys.length; return sys.length === want && ch.lines.every(l => l.getBBox().width * ch.zoom <= W + 2); }
function render(o, host, ch, mode, W, zoom) {
  host.style.width = (mode === 'line' ? 4000 : W) + 'px'; host.innerHTML = '';
  const f = S.score.firstNo; const R = o.EngravingRules; R.RenderSingleHorizontalStaffline = mode === 'line'; R.PageTopMargin = mode === 'line' ? 1.5 : 1; R.PageBottomMargin = mode === 'line' ? 1 : 2; R.PageLeftMargin = 1.6; R.PageRightMargin = 1; R.RenderXMeasuresPerLineAkaSystem = mode === 'line' ? 0 : ch.n; R.StretchLastSystemLine = mode !== 'line' && !ch.short;
  o.setOptions({drawFromMeasureNumber:ch.a + f, drawUpToMeasureNumber:ch.b + f, renderSingleHorizontalStaffline:mode === 'line'});
  o.zoom = zoom; o.render();
  // The library empties its last drawing before making the next one. Each stretch of bars stays on the page, so take the drawing off its list.
  o.drawer.Backends.length = 0; if (ch.dry) { host.innerHTML = ''; return; }
  const svg = host.querySelector('svg'); ch.svg = svg; ch.el.innerHTML = ''; ch.el.appendChild(svg);
  ch.refs = []; const ML = o.GraphicSheet.MeasureList;
  for (let m = ch.a; m <= ch.b; m++) (ML[m] || []).forEach((gm, si) => { if (!gm) return; for (const se of gm.staffEntries) for (const ve of se.graphicalVoiceEntries) for (const n of ve.notes) {
    const sn = n.sourceNote; if (!sn || sn.isRest() || !n.getSVGGElement) continue; const g = n.getSVGGElement(); if (!g) continue; const heads = g.querySelectorAll('.vf-notehead'); const hd = heads[n.vfnoteIndex || 0] || heads[0]; if (!hd) continue;
    ch.refs.push({k:[m, si + 1, sn.halfTone + 12, sn.IsGraceNote ? 'g' : Math.round(sn.getAbsoluteTimestamp().RealValue * 4 * 50)].join('|'), m, si:si + 1, midi:sn.halfTone + 12, q:sn.getAbsoluteTimestamp().RealValue * 4, grace:!!sn.IsGraceNote, el:hd}); } });
  ch.marks = document.createElement('div'); ch.marks.className = 'marks'; ch.el.appendChild(ch.marks);
  ch.lines = [...svg.querySelectorAll('.osmd-staffline')]; ch.staves = ML[ch.a] ? ML[ch.a].length : 2;
}
/* Tie every drawn notehead to the note it stands for, and measure where it sits. */
function locate(ch) {
  const box = ch.el.getBoundingClientRect(); const ln = ch.lines.map(g => { const r = g.getBoundingClientRect(); return {top:r.top - box.top, bot:r.bottom - box.top, l:r.left - box.left, r:r.right - box.left}; });
  ch.systems = []; for (let i = 0; i < ln.length; i += ch.staves) { const g = ln.slice(i, i + ch.staves); ch.systems.push({top:Math.min(...g.map(x => x.top)), bot:Math.max(...g.map(x => x.bot)), l:Math.min(...g.map(x => x.l)), r:Math.max(...g.map(x => x.r))}); }
  for (const r of ch.refs) { const b = r.el.getBoundingClientRect(); r.x = b.left + b.width / 2 - box.left; r.y = b.top + b.height / 2 - box.top; r.ch = ch; const k = r.m + '|' + r.midi; (S.map.get(k) || S.map.set(k, []).get(k)).push(r); r.sys = ch.systems.findIndex(s => r.y >= s.top - 6 && r.y <= s.bot + 6); }
}
function drawn(n) { // the drawn heads for one note, tied parts included
  if (n.els !== undefined && n.elsKey === drawKey) return n.els; const out = [];
  for (const x of n.refs) { const c = S.map && S.map.get(x.m + '|' + x.midi); if (!c) continue; if (x.grace) { const g = c.filter(r => r.grace && r.si === x.staff); if (g.length) out.push(g[Math.min(x.nth || 0, g.length - 1)]); continue; } let best = null, bd = 9; for (const r of c) { if (r.grace || (r.si !== x.staff)) continue; const d = Math.abs(r.q - x.q); if (d < bd && d < .08) { bd = d; best = r; } } if (best) out.push(best); }
  const base = Object.getPrototypeOf(n) !== Object.prototype && Object.getPrototypeOf(n).refs ? Object.getPrototypeOf(n) : n; base.els = out; base.elsKey = drawKey; return out;
}
function dimHands() { if (!S.chunks) return; const h = activeHand(); for (const ch of S.chunks) ch.lines.forEach((g, i) => g.classList.toggle('dim', set.dimOther && h !== 'B' && S.score.nStaves > 1 && (h === 'R' ? i % ch.staves > 0 : i % ch.staves === 0))); }
const paint = (n, col) => { for (const r of drawn(n)) { r.el.querySelectorAll('path').forEach(p => { p.style.fill = col || ''; p.style.stroke = col || ''; }); if (r.el.tagName === 'path') { r.el.style.fill = col || ''; } } };
function clearMarks() { if (!S || !S.chunks) return; S.score.notes.forEach(n => { if (n.tint) { paint(n, ''); n.tint = null; } }); S.chunks.forEach(c => c.marks.innerHTML = ''); cur = null; }
const tint = (n, col) => { const b = Object.getPrototypeOf(n).refs ? Object.getPrototypeOf(n) : n; b.tint = col; paint(n, col); };
function xOf(q) { // where a moment sits on the page
  if (!S.pos || S.pos.key !== drawKey) { const by = new Map(); for (const ch of S.chunks) for (const r of ch.refs) { if (r.grace || r.sys < 0) continue; const k = Math.round(r.q * 50); const e = by.get(k); if (!e) by.set(k, {q:r.q, ch:r.ch, sys:r.sys, x:r.x, n:1}); else { e.x = Math.min(e.x, r.x); } } S.pos = {key:drawKey, a:[...by.values()].sort((a, b) => a.q - b.q)}; }
  const a = S.pos.a; if (!a.length) return null; let lo = 0, hi = a.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m].q <= q + .015) lo = m; else hi = m - 1; }
  const p = a[lo], n = a[lo + 1]; let x = p.x; if (q > p.q + .02) { const s = p.ch.systems[p.sys]; const nx = n && n.ch === p.ch && n.sys === p.sys ? n : {x:s.r, q:n ? n.q : S.score.measures[S.to].start + S.score.measures[S.to].len}; x = p.x + (nx.x - p.x) * E.clamp((q - p.q) / Math.max(.01, nx.q - p.q), 0, 1); } return {ch:p.ch, sys:p.sys, x};
}
let cur = null;
function cursorAt(q, jump) {
  const p = S && S.chunks && S.chunks.length ? xOf(q) : null; if (!p) return; const s = p.ch.systems[p.sys]; if (!s) return;
  if (!cur || !cur.isConnected || cur.parentNode !== p.ch.marks) { if (cur) cur.remove(); cur = document.createElement('div'); cur.className = 'cur'; p.ch.marks.appendChild(cur); }
  cur.style.left = (p.x - 10) + 'px'; cur.style.top = (s.top - 6) + 'px'; cur.style.height = (s.bot - s.top + 12) + 'px';
  const paper = $('#paper');
  if (S.mode === 'line') { const x = p.ch.el.offsetLeft + p.x, v = paper.clientWidth, off = x - paper.scrollLeft; if (off > v * .72 || off < 30) glide(paper, 'scrollLeft', x < v * .72 ? 0 : x - v * .24); }
  else follow(p, s, paper, jump);
}
/* Keep the row being played in view with the next one under it. When only one row fits, turn to the next a little early. */
function follow(p, s, paper, jump) {
  const top = (c, y) => c.offsetTop + y.top - 14, end = (c, y) => c.offsetTop + y.bot + 12, v = paper.clientHeight, ci = S.chunks.indexOf(p.ch), nc = p.ch.systems[p.sys + 1] ? p.ch : S.chunks[ci + 1], ns = nc && (nc === p.ch ? nc.systems[p.sys + 1] : nc.systems[0]), id = ci + ':' + p.sys, fresh = S.at !== id; S.at = id;
  const y0 = top(p.ch.el, s), y1 = end(p.ch.el, s), want = gl && gl.k === 'scrollTop' ? gl.to : paper.scrollTop, both = ns && end(nc.el, ns) - y0 <= v + 20;
  if (ns && !both && run && p.x > s.l + (s.r - s.l) * (run.kind === 'follow' ? .9 : .8)) { glide(paper, 'scrollTop', Math.min(top(nc.el, ns), Math.max(y0, end(nc.el, ns) - v))); return; }
  if (y0 < want - 2 || (y1 > want + v + 2 && y1 - y0 <= v) || y0 >= want + v || (fresh && ns && end(nc.el, ns) > want + v + 2)) glide(paper, 'scrollTop', y0);
}
let gl = null; const calm = matchMedia('(prefers-reduced-motion:reduce)');
function glide(el, k, to) { to = Math.max(0, Math.min(to, k === 'scrollLeft' ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight)); if (gl && gl.to === to) return; if (calm.matches) { el[k] = to; return; } const from = el[k], t0 = now(), me = gl = {to, k}; const f = () => { if (gl !== me) return; const u = E.clamp((now() - t0) / 260, 0, 1); el[k] = from + (to - from) * (1 - (1 - u) ** 3); if (u < 1) requestAnimationFrame(f); else gl = null; }; requestAnimationFrame(f); }
function mark(ch, x, y, cls, text) { const d = document.createElement('div'); d.className = 'mk ' + cls; d.textContent = text; d.style.left = x + 'px'; d.style.top = y + 'px'; ch.marks.appendChild(d); return d; }

/* ================= on-screen keys ================= */
const isB = m => [1,3,6,8,10].includes(m % 12); let keyEls = {};
function buildKeys() {
  let lo = 60, hi = 72; for (const n of S.score.notes) if (n.m >= S.from && n.m <= S.to) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }
  lo -= 1; hi += 1; while (isB(lo) || ![0, 5].includes(lo % 12)) lo--; while (isB(hi) || ![4, 11].includes(hi % 12)) hi++; lo = Math.max(21, lo); hi = Math.min(108, hi);
  const whites = []; for (let m = lo; m <= hi; m++) if (!isB(m)) whites.push(m); const W = $('#keys-wrap').clientWidth, ww = E.clamp(W / whites.length, 17, 46), K = $('#keys'); K.style.width = ww * whites.length + 'px'; K.innerHTML = ''; keyEls = {};
  whites.forEach((m, i) => { const d = document.createElement('div'); d.className = 'k w'; d.style.left = i * ww + 'px'; d.style.width = ww + 'px'; d.dataset.m = m; if (m % 12 === 0) d.innerHTML = `<span>C${m / 12 - 1}</span>`; K.appendChild(d); keyEls[m] = d;
    if (i < whites.length - 1 && isB(m + 1)) { const b = document.createElement('div'); b.className = 'k b'; b.style.left = (i + 1) * ww - ww * .3 + 'px'; b.style.width = ww * .6 + 'px'; b.dataset.m = m + 1; K.appendChild(b); keyEls[m + 1] = b; } });
}
function hintKeys(notes) { for (const m in keyEls) keyEls[m].classList.remove('nr', 'nl'); if (!notes || set.hints === 'never') return; let x = []; for (const n of notes) { const k = keyEls[n.midi]; if (k) { k.classList.add(n.hand === 'L' ? 'nl' : 'nr'); x.push(k.offsetLeft); } }
  const w = $('#keys-wrap'); if (x.length && w.scrollWidth > w.clientWidth + 4) { const a = Math.min(...x), b = Math.max(...x); if (a < w.scrollLeft + 10 || b > w.scrollLeft + w.clientWidth - 40) w.scrollLeft = (a + b) / 2 - w.clientWidth / 2; } }
const flash = (m, c, ms) => { const k = keyEls[m]; if (!k) return; k.classList.remove('ok', 'no'); k.classList.add(c); if (ms) setTimeout(() => k.classList.remove(c), ms); };
const touching = {};
function keyDown(e) { const k = document.elementFromPoint(e.clientX, e.clientY); const el = k && k.closest && k.closest('.k'); if (!el) return; e.preventDefault(); Sound.start(); const m = +el.dataset.m, r = el.getBoundingClientRect(), v = Math.round(38 + 62 * E.clamp((e.clientY - r.top) / r.height, 0, 1)); keyUp(e); touching[e.pointerId] = {m, h:Player.on() ? Player.note(m, v) : Sound.ctx && Sound.note(m, v, Sound.ctx.currentTime)}; noteOn(m, v, now(), 'touch'); }
function keyUp(e) { const t = touching[e.pointerId]; if (!t) return; delete touching[e.pointerId]; if (t.h) t.h.end(Sound.ctx ? Sound.ctx.currentTime : 0); noteOff(t.m); }

/* More room for the notes: while playing on a short screen the headings step aside, and with a real piano the drawn keys shrink. */
function room() { const p = $('#practice'); p.classList.toggle('playing', !!run); p.classList.toggle('following', !!run && run.kind === 'follow'); $('#fbar').hidden = !(run && run.kind === 'follow'); p.classList.toggle('real', Midi.state === 'on'); p.classList.toggle('nokeys', !set.keys); }

/* ================= key presses arrive here, from the piano or the screen ================= */
function noteOn(m, vel, t, src) {
  for (const f of Midi.listeners) f(m, vel, t, src);
  if (panelKind === 'midi') midiPanel(true);
  if (!S) return;
  if (!run) { if ((S.stage === 'R' || S.stage === 'L' || S.stage === 'B') && !S.next && $('#panel').hidden) startLearn(true); else { flash(m, 'ok'); return; } }
  if (run.kind === 'learn') learnPress(m); else if (run.kind === 'perform') performPress(m, vel, t); else if (run.kind === 'follow') followKey(m); else flash(m, 'ok');
}
function noteOff(m) { const k = keyEls[m]; if (k) k.classList.remove('ok', 'no'); }

/* ================= transport ================= */
function halt() { Metro.stop(); if (!run) return; const r = run; run = null; clearInterval(r.timer); cancelAnimationFrame(r.raf); clearTimeout(r.hint); clearTimeout(r.again); Sound.hush(); Player.stop(); Midi.hush(); $('#count').hidden = true; if (r.lock) r.lock.release().catch(() => {}); if (r.kind === 'follow') followEnd(r); if (S) refresh(); }
async function awake(r) { try { r.lock = await navigator.wakeLock.request('screen'); if (run !== r) r.lock.release(); } catch (e) {} }
/* Sends sound a little ahead of time so a busy screen can't make it stutter. */
function schedule(r, items, play) { r.i = 0; items.sort((a, b) => a.at - b.at); const f = () => { const h = Sound.ctx.currentTime + .35; while (r.i < items.length && r.c0 + items[r.i].at < h) { play(items[r.i], Math.max(Sound.ctx.currentTime, r.c0 + items[r.i].at)); r.i++; } }; f(); r.timer = setInterval(f, 60); }
/* The same through the phone's own player: everything made first, then started. `r.at()` is the time since the first note. */
async function record(r, items, sound, pre, len) {
  const o = Midi.out(), draw = () => Player.make(pre + len, async s => { let k = 0; for (const it of items) { if (it.ev && !Midi.out()) { const b = 21 + 3 * Math.round((it.ev.midi - 21) / 3); if (!s.buf[b]) { s.tone(b); if (++k % 3 === 0) await wait(0); } } sound(s, it, pre + it.at); } });
  const d = await draw(); if (run !== r) return false; if (!await Player.play(d)) return false; if (run !== r) { Player.stop(); return false; } r.at = () => Player.time() - pre; r.player = true;
  r.redo = async () => { const d = await draw(); if (run === r) await Player.play(d, {from:Player.time() + .02}); };
  if (o) { const ev = items.filter(i => i.ev).sort((a, b) => a.at - b.at); let i = 0; const f = () => { const t = r.at(); while (i < ev.length && ev[i].at < t + .35) { const e = ev[i++], p = now() + (e.at - t) * 1000; Midi.sent = Midi.sent || new Set(); Midi.sent.add(e.ev.midi); try { o.send([0x90, e.ev.midi, e.ev.vel], p); o.send([0x80, e.ev.midi, 0], p + Math.max(40, (e.ev.off - e.ev.t) * 1000 - 15)); } catch (x) {} } }; f(); r.timer = setInterval(f, 60); } return true;
}
const recNote = (s, e, t) => { if (!Midi.out()) s.note(e.midi, e.vel, t, t + e.off - e.t); };
function voice(ev, t, r) { const o = Midi.out(); if (o) { const p = t => now() + (t - Sound.ctx.currentTime) * 1000; Midi.sent = Midi.sent || new Set(); Midi.sent.add(ev.midi); try { o.send([0x90, ev.midi, ev.vel], p(t)); o.send([0x80, ev.midi, 0], p(t + Math.max(.04, ev.off - ev.t - .015))); return; } catch (e) {} } Sound.note(ev.midi, ev.vel, t, t + ev.off - ev.t); }
/* The metronome on its own, for learning at your own pace or trying a speed. In Listen and In time the clicks are part of the music's own schedule. */
const Metro = {
  timer:0, id:null, src:null, live:[],
  async start(src, bar) {
    this.stop(); if (Player.on()) { Player.wake(); const id = this.id = {}; this.src = src; let w = E.written(S.score, bar()), sp = S.tempo; const go = async () => { const ok = await Player.metro(w); if (!ok && this.id === id) { this.stop(); toast('The sound didn\'t start. Tap it again.'); } }; this.timer = setInterval(() => { if (this.id !== id || !S) return; const x = E.written(S.score, bar()); if (x.beat !== w.beat || x.beats !== w.beats || S.tempo !== sp) { w = x; sp = S.tempo; go(); } }, 150); await go(); if (this.id !== id && !this.id) Player.stop(); return; }
    Sound.start(); const id = this.id = {}; this.src = src; if (!await Sound.alive()) { if (this.id === id) { this.stop(); Sound.stale = true; toast('The sound didn\'t start. Tap it again.'); } return; } if (this.id !== id) return;
    let next = Sound.ctx.currentTime + .1, i = 0; const f = () => { if (this.id !== id || !S) return; const c = Sound.ctx.currentTime; if (next < c - .3) next = c + .05;
      while (next < c + .15) { const w = E.written(S.score, bar()); if (i >= w.beats) i = 0; this.live.push(Sound.tick(Math.max(c, next), i === 0)); if (this.live.length > 8) this.live.shift(); i++; next += w.beat * 100 / S.tempo; } };
    f(); this.timer = setInterval(f, 40);
  },
  stop() { clearInterval(this.timer); if (this.src && Player.id) Player.stop(); this.id = null; this.src = null; if (Sound.ctx) for (const h of this.live) try { h.g.gain.cancelScheduledValues(0); h.g.gain.value = 0; h.s.stop(); } catch (e) {} this.live = []; }
};
const learnMetro = () => Metro.start('learn', () => run && run.L ? (run.L.step || run.L.steps[0]).m : S.from);
function toggleClick() {
  const k = learning() ? 'learnClick' : 'tempoClick'; set[k] = !set[k]; saveSet(); refresh(); if (panelKind === 'tempo') tempoSync();
  if (run && run.kind === 'learn') set[k] ? learnMetro() : Metro.stop(); else if (run && run.redo) run.redo(); toast(!set[k] ? 'Metronome off.' : run ? 'Metronome on.' : `Metronome on. It starts when you tap ${S.stage === 'listen' ? 'Play' : 'Start'}.`, 2200);
}
/* The phone took the sound away mid-play: try to get it back, otherwise stop and say so. */
function soundChanged() { const r = run; if (!r || r.kind === 'learn' || !r.c0 || r.player || !Sound.ctx || Sound.ctx.state === 'running') return; Sound.stale = true; Sound.ctx.resume().catch(() => {}); setTimeout(() => { if (run !== r || (Sound.ctx && Sound.ctx.state === 'running')) return; halt(); ready(); say('Your phone paused the sound. Tap ' + (S.stage === 'listen' ? 'Play' : 'Start') + ' to go again.'); }, 700); }
async function prepare(hand) { if (Player.on()) return true; Sound.start(); const roots = new Set(); for (const n of S.score.notes) if (n.m >= S.from && n.m <= S.to && !Midi.out()) roots.add(21 + 3 * Math.round((n.midi - 21) / 3)); let k = 0; for (const r of roots) if (!Sound.buf[r]) { Sound.tone(r); if (++k % 3 === 0) await wait(0); } return Sound.alive(); }

/* ================= following along ================= */
/* The whole piece as sheet music that keeps up with the player, by microphone or from the plugged-in piano. The microphone has a
   sound connection of its own, apart from the one that plays, and nothing it hears is kept or sent anywhere. */
async function startFollow() {
  if (!S || run) { if (run) halt(); if (!S) return; } closePanel(); Metro.stop(); Sound.hush(); const keys = Midi.state === 'on', r = run = {kind:'follow', home:[S.from, S.to, S.stage, S.hand, S.custom, S.pi], level:0}, S0 = S;
  let ask = null; if (!keys) ask = openMic(r).then(() => null, e => e || new Error('no')); // asked for straight from the tap, as phones require
  $('#fsay').textContent = keys ? 'Setting out the music…' : 'Waiting for the microphone…'; clearMarks(); if (cur) { cur.remove(); cur = null; } result = null; refresh();
  if (ask) { const e = await ask; if (run !== r) { closeMic(r); return; } if (e) { halt(); ready(); micPanel(e); return; } }
  const at = 0; S.from = 0; S.to = S.score.measures.length - 1; $('#fsay').textContent = 'Setting out the music…'; await wait(30); await draw(); if (run !== r || S !== S0) return;
  r.src = keys ? new Follow.Keys() : r.ear; r.keys = keys; r.tr = new Follow.Tracker(S.score, at); r.bar = -1; r.now = {bar:at, i:r.tr.best, q:S.score.measures[at].start}; awake(r); followShow(r, true); r.last = now(); r.heard = now(); r.timer = setInterval(() => followTick(r), Follow.HOP * 1000);
}
async function openMic(r) {
  const md = navigator.mediaDevices, AC = window.AudioContext || window.webkitAudioContext; if (!md || !md.getUserMedia || !AC) throw Object.assign(new Error('none'), {name:'NoMicrophone'});
  Sound.mic = true; const shut = Sound.close(), c = r.mc = new AC(); c.resume().catch(() => {}); await shut; try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch (e) {} r.stream = await md.getUserMedia({audio:{echoCancellation:false, noiseSuppression:false, autoGainControl:false}}); Sound.used = true; Player.use(true); if (run !== r) { closeMic(r); return; }
  if (c.state !== 'running') await Promise.race([c.resume(), wait(1500)]); const an = r.an = c.createAnalyser(), z = c.createGain(); an.fftSize = 16384; z.gain.value = 0; c.createMediaStreamSource(r.stream).connect(an); an.connect(z); z.connect(c.destination); // turned all the way down: only there to keep it running
  r.buf = new Float32Array(16384); r.ear = new Follow.Listener(c.sampleRate); r.stream.getAudioTracks().forEach(t => { t.onended = () => { if (run === r) { stopFollow(); toast('The microphone stopped. Tap Follow to go again.', 5000); } }; });
}
async function closeMic(r) {
  const c = r.mc; if (r.stream) r.stream.getTracks().forEach(t => { t.onended = null; t.stop(); }); r.stream = r.mc = r.an = null; if (!c) return;
  try { await Promise.race([c.close(), wait(600)]); } catch (e) {} try { if (navigator.audioSession) navigator.audioSession.type = 'auto'; } catch (e) {} await wait(150); Sound.mic = false; // the page's own sound opens afresh at the next tap
}
function followEnd(r) { closeMic(r); if (r.el) r.el.remove(); if (S && r.home) { [S.from, S.to, S.stage, S.hand, S.custom, S.pi] = r.home; } }
async function stopFollow() {
  const r = run; if (!r || r.kind !== 'follow' || r.ending) return; r.ending = true; r.tr = null; clearInterval(r.timer); $('#fsay').textContent = 'Going back to your passage…'; await closeMic(r); if (run !== r || await startOver(r)) return; halt(); $('#sheet').innerHTML = ''; drawKey = ''; await draw(); buildKeys(); refresh(); ready();
}
/* After the microphone, some iPhones only give a page its full sound back once it has been loaded again. So load it again, if it can
   be reached, and carry on at the same passage. */
async function startOver(r) {
  if (!Sound.used || document.hidden || window.__PREVIEW || !S) return false; let ok = false;
  try { const a = new AbortController(), t = setTimeout(() => a.abort(), 2500); ok = navigator.onLine !== false && (await fetch(location.href, {method:'HEAD', cache:'no-store', signal:a.signal})).ok; clearTimeout(t); sessionStorage.setItem('barbybar-back', JSON.stringify({id:S.rec.id, f:S.from, t:S.to, stage:S.stage, ...(r ? {f:r.home[0], t:r.home[1], stage:r.home[2]} : {}), at:Date.now()})); } catch (e) { return false; }
  if (!ok || (run && run !== r)) return false; location.reload(); return true;
}
async function comeBack() { let b = null; try { b = JSON.parse(sessionStorage.getItem('barbybar-back')); sessionStorage.removeItem('barbybar-back'); } catch (e) {} if (!b || Date.now() - b.at > 60000) return; await openScore(b.id, b); }
/* A look every 40 thousandths of a second. If the phone was busy, the ones it missed are made up from the last third of a second. */
function followTick(r) {
  if (run !== r || !r.tr) return; const t = now(); let k = Math.round((t - r.last) / (Follow.HOP * 1000)); if (k < 1) return; r.last += k * Follow.HOP * 1000; if (k > 12) r.last = t; k = Math.min(k, 4); let f = null;
  if (!r.keys) { if (r.mc.state !== 'running') { if (t - r.heard > 3000 && !r.told) { r.told = true; $('#fsay').textContent = 'The microphone is paused. Tap the page to wake it.'; } return; } r.an.getFloatTimeDomainData(r.buf); }
  for (let j = k - 1; j >= 0; j--) { if (r.keys) f = r.src.look(); else { const end = r.buf.length - Math.round(j * Follow.HOP * r.ear.rate); f = r.src.look(r.buf.subarray(end - r.ear.need, end)); } r.now = r.tr.sound(f); }
  r.level = Math.max(f.level > .03 ? Math.min(1, f.level) : 0, r.level * .8); const n = Math.ceil(r.level * 4); if (n !== r.lit) { r.lit = n; document.querySelectorAll('#hear i').forEach((x, i) => x.classList.toggle('y', i < n)); } if (n) { r.heard = t; r.told = false; } followShow(r);
}
/* A key on the plugged-in piano: from here on follow that and let the microphone go. */
function followKey(m) { const r = run; if (!r.tr) return; if (!r.keys) { closeMic(r); r.src = new Follow.Keys(); r.keys = true; r.bar = -1; r.last = now(); } r.src.press(m); }
/* Where a bar sits: its row, and its left and right edges. */
function barBox(m) { const M = S.score.measures[m], p = xOf(M.start + .001); if (!p) return null; const s = p.ch.systems[p.sys], q = m < S.to ? xOf(S.score.measures[m + 1].start + .001) : null, b = m > S.from ? xOf(M.start - .05) : null, first = !b || b.ch !== p.ch || b.sys !== p.sys; return {ch:p.ch, sys:p.sys, s, l:first ? s.l : p.x - 15, r:q && q.ch === p.ch && q.sys === p.sys ? q.x - 15 : s.r}; }
function followShow(r, jump) {
  if (r.busy) return; // the page is being set out again, for a turned phone
  const m = r.now.bar, on = r.keys ? !r.tr.start : !!r.tr.hears; if (on) r.been = true; if (m !== r.bar || on !== r.on || !r.el) { r.on = on; r.bar = m; const b = barBox(m); if (b) { if (!r.el || r.el.parentNode !== b.ch.marks) { if (r.el) r.el.remove(); r.el = document.createElement('div'); r.el.className = 'fbox'; b.ch.marks.appendChild(r.el); } Object.assign(r.el.style, {left:b.l + 'px', top:b.s.top - 8 + 'px', width:Math.max(20, b.r - b.l) + 'px', height:b.s.bot - b.s.top + 16 + 'px'}); }
    $('#fsay').innerHTML = `<b>Bar ${esc(label(m))}</b> ${on ? 'Following your piano' : r.been ? 'Waiting for your piano' : 'Play, or tap a bar'}`; }
  if (r.free > now()) return; // the player is looking around the page
  const p = xOf(Math.max(S.score.measures[m].start + .001, r.now.q || 0)); if (p && S.mode !== 'line') follow(p, p.ch.systems[p.sys], $('#paper'), jump); else if (p) { const paper = $('#paper'), x = p.ch.el.offsetLeft + p.x, v = paper.clientWidth, off = x - paper.scrollLeft; if (off > v * .7 || off < 30) glide(paper, 'scrollLeft', x - v * .2); }
}
/* Tap a bar to say "I'm here". */
function followTap(e) {
  const r = run; if (!r || r.kind !== 'follow' || !r.tr) return; if (r.mc && r.mc.state !== 'running') r.mc.resume().catch(() => {}); for (const ch of S.chunks) { const b = ch.el.getBoundingClientRect(), y = e.clientY - b.top, x = e.clientX - b.left; if (y < 0 || y > b.height) continue; let best = null, bd = 1e9; for (let m = ch.a; m <= ch.b; m++) { const o = barBox(m); if (!o) continue; const dy = Math.max(0, o.s.top - y, y - o.s.bot), dx = Math.max(0, o.l - x, x - o.r), d = dy * 3 + dx; if (d < bd) { bd = d; best = m; } } if (best !== null) { r.free = 0; r.tr.place(best); r.now = {bar:best, i:r.tr.best, q:S.score.measures[best].start}; followShow(r); } return; }
}
function micPanel(e) {
  const no = /NotAllowed|Security|Permission/i.test(e.name || ''), none = /NoMicrophone|NotSupported|TypeError/i.test(e.name || '');
  panel('other', `<h3>${no ? 'The microphone is off' : none ? 'No microphone here' : 'The microphone didn\'t start'}</h3><p>${no ? 'Follow needs it to hear your piano. Allow the microphone for this browser in your phone\'s settings, then tap Follow again.' : none ? 'This browser doesn\'t let the page use the microphone. You can open the page in Safari and add your scores there.' : 'Close anything else that\'s using it, then tap Follow again.'}</p>
   <p class="quiet" style="margin-top:10px">With your piano plugged in, Follow works from the keys and doesn't need the microphone.</p><p class="quiet" style="margin-top:10px">${esc(e.name || '')} ${esc(String(e.message || '').slice(0, 90))}</p>`);
}

async function startListen() {
  if (run) return; Metro.stop(); const pl = Player.on(); if (pl) Player.wake(); else Sound.start(); clearMarks(); result = null; S.next = null; const r = run = {kind:'listen'}; refresh(); say('Getting the sound ready…'); await drawing; const snd = await prepare(); if (run !== r) return; if (!snd) { Sound.stale = true; halt(); S.next = null; refresh(); say('The sound didn\'t start. Tap Play again.'); return; } awake(r);
  const sp = S.tempo / 100, pf = E.performance(S.score, S.from, S.to, S.hand, sp), items = pf.events.map(e => ({at:e.t, ev:e})).concat(E.clicks(S.score, S.from, S.to, sp).map(c => ({at:c.t, tick:1, met:1, down:c.down})));
  if (pl) { if (!await record(r, items, (s, it, t) => it.tick ? set.tempoClick && s.tick(t, it.down) : recNote(s, it.ev, t), .2, pf.dur + .6)) { if (run !== r) return; halt(); S.next = null; refresh(); say('The sound didn\'t start. Tap Play again.'); return; } } else { r.c0 = Sound.ctx.currentTime + .2; r.at = () => Sound.ctx.currentTime - r.c0; } say(S.hand === 'B' ? 'Listen and follow the blue band.' : S.hand === 'R' ? '<span class="r">Right hand only.</span>' : '<span class="l">Left hand only.</span>');
  if (!pl) schedule(r, items, (it, t) => it.tick ? set.tempoClick && Sound.tick(t, it.down) : voice(it.ev, t, r));
  const q0 = pf.sl.q0, lit = new Set(); const f = () => { if (run !== r) return; const t = r.at(); if (t >= 0) { cursorAt(qOf(t * sp)); for (const e of pf.events) { if (e.t > t) break; if (!lit.has(e) && e.t <= t) { lit.add(e); if (t - e.t < .3) { const k = keyEls[e.midi]; if (k) { k.classList.add(e.n && e.n.hand === 'L' ? 'nl' : 'nr'); setTimeout(() => k.classList.remove('nl', 'nr'), Math.min(900, (e.end - e.t) * 900)); } } } } }
    if (t > pf.dur + .25) { markDone('listen'); if (S.loop) { halt(); startListen(); } else { halt(); S.next = nextStage() ? 'stage' : null; say('That\'s the passage. Tap Listen to hear it again.'); refresh(); } return; } r.raf = requestAnimationFrame(f); }; r.raf = requestAnimationFrame(f);
}
const qOf = rel => { const abs = rel + S.score.secAt(S.score.measures[S.from].start); let x = S.score.tempos[0]; for (const t of S.score.tempos) if (t.sec <= abs + 1e-9) x = t; return Math.min(x.q + (abs - x.sec) * x.bpm / 60, S.score.measures[S.to].start + S.score.measures[S.to].len - .001); };

/* ---- learn ---- */
const nm = ns => { const g = h => ns.filter(n => (n.hand === 'L' ? 'L' : 'R') === h).map(n => esc(n.name)).join(' '); const r = g('R'), l = g('L'); return (r ? `<span class="r">${r}</span>` : '') + (r && l ? ' with ' : '') + (l ? `<span class="l">${l}</span>` : ''); };
function startLearn(silent) {
  if (run) return; Metro.stop(); clearMarks(); result = null; S.next = null; if (Player.on()) Player.wake(); else Sound.start(); const sl = E.slice(S.score, S.from, S.to, activeHand()); const L = new E.Learner(sl); if (!L.steps.length) { say('There is nothing for this hand here.'); return; }
  run = {kind:'learn', L}; awake(run); refresh(); showStep(); if (set.learnClick) learnMetro();
}
function showStep() { const L = run.L, s = L.step; cursorAt(s.q); clearTimeout(run.hint); const show = () => { if (!run || run.L !== L) return; hintKeys(L.need); say('Play ' + nm(L.need)); }; if (set.hints === 'always') show(); else { hintKeys(null); say(`Bar ${esc(label(s.m))}`); if (set.hints === 'slip') run.hint = setTimeout(show, 4000); } }
function learnPress(m) {
  const L = run.L, r = L.press(m);
  if (r.kind === 'wrong') { flash(m, 'no', 350); if (set.hints !== 'never') { hintKeys(L.need); say(`<span class="bad">Not that one.</span> Play ${nm(L.need)}`); } else say('<span class="bad">Not that one.</span>'); return; }
  flash(m, 'ok'); if (r.note) tint(r.note, r.note.hand === 'L' ? '#A65E00' : '#2B5FB3');
  if (L.done) { finishLearn(); return; } if (r.advanced.length) showStep(); else if (r.kind === 'hit') { if (set.hints === 'always') { hintKeys(L.need); say('Now add ' + nm(L.need)); } }
}
function finishLearn() {
  const L = run.L, slips = L.stepSlip.size, ok = slips <= Math.max(1, Math.floor(L.steps.length * .1)), worst = Object.entries(L.slipBars).sort((a, b) => b[1] - a[1])[0]; hintKeys(null); const stage = S.stage; halt();
  if (ok) { markDone(stage); S.next = nextStage() ? 'stage' : null; say(slips ? `<span class="good">Got it</span>, with ${slips} slip${slips > 1 ? 's' : ''}.` : '<span class="good">Clean.</span> Every note right first time.'); }
  else { S.next = null; say(`You found them all, with ${slips} slips${worst ? `, mostly in bar ${esc(label(+worst[0]))}` : ''}. Once more?`); }
  refresh(); if (S.loop) { const s0 = S; setTimeout(() => { if (S === s0 && !run && S.stage === stage && S.loop) { S.next = null; startLearn(); } }, 1400); }
}

/* ---- play in time, graded ---- */
async function startPerform() {
  if (run) return; Metro.stop(); const pl = Player.on(); if (pl) Player.wake(); else Sound.start(); clearMarks(); result = null; S.next = null; closePanel(); const r = run = {kind:'perform', played:[]}; refresh(); say('Getting ready…'); await drawing; const snd = await prepare(); if (run !== r) return; if (!snd) { Sound.stale = true; toast('There is no sound right now, so follow the count on screen.'); } awake(r);
  const sp = r.speed = S.tempo / 100, hand = r.hand = S.hand, sl = r.sl = E.slice(S.score, S.from, S.to, hand), ci = E.countIn(S.score, S.from, sp), dur = r.dur = sl.dur / sp; hintKeys(null);
  if (!pl) r.c0 = Sound.ctx.currentTime + .25 + ci.len; const lag = pl ? (set.latP || 0) : set.latency === null ? Sound.lag() : set.latency; if (!pl) r.p0 = now() + (r.c0 - Sound.ctx.currentTime) * 1000 + E.clamp(lag, -50, 400); // when the first beat is heard
  const items = []; for (let i = 0; i < ci.n; i++) items.push({at:i * ci.beat - ci.len, tick:1, down:i % ci.per === 0}); E.clicks(S.score, S.from, S.to, sp).forEach(c => items.push({at:c.t, tick:1, met:1, down:c.down}));
  if (set.other && hand !== 'B') { const o = E.performance(S.score, S.from, S.to, hand === 'R' ? 'L' : 'R', sp); o.events.filter(e => !e.n || e.n.hand !== 'B').forEach(e => items.push({at:e.t, ev:e})); }
  if (pl) { const ok = await record(r, items, (s, it, t) => it.tick ? (!it.met || set.tempoClick) && s.tick(t, it.down) : recNote(s, it.ev, t), .25 + ci.len, dur + 1.5); if (run !== r) return; if (!ok) { halt(); ready(); say('The sound didn\'t start. Tap Start again.'); return; } r.p0 = now() - r.at() * 1000 + E.clamp(lag, -50, 400); }
  else schedule(r, items, (it, t) => it.tick ? (!it.met || set.tempoClick) && Sound.tick(t, it.down) : voice(it.ev, t, r));
  r.fol = new E.Follower(sl.notes.map(n => ({t:n.t / sp, midi:n.midi, opt:n.opt}))); r.left = sl.notes.map(n => ({n, t:n.t / sp})); r.need = sl.notes.filter(n => !n.opt).length; r.got = 0;
  const cnt = $('#count'); say('Count in…'); cursorAt(sl.q0, true);
  const f = () => { if (run !== r) return; if (pl && now() < r.p0 - 60) r.p0 = now() - r.at() * 1000 + E.clamp(lag, -50, 400); const t = (now() - r.p0) / 1000; if (t < 0) { const k = Math.floor((t + ci.len) / ci.beat); cnt.hidden = k < 0; cnt.textContent = k % ci.per + 1; } else { if (!cnt.hidden) { cnt.hidden = true; say('Playing…'); } cursorAt(qOf(Math.min(t * sp, sl.dur - .001))); } if (t > dur + (r.got >= r.need ? .3 : 1.3)) { finishPerform(); return; } r.raf = requestAnimationFrame(f); }; r.raf = requestAnimationFrame(f);
}
function performPress(m, vel, t) {
  const r = run; if (!r.p0) return; const x = (t - r.p0) / 1000; if (x < -.6) return; r.played.push({t:x, midi:m, vel}); // the live colours are a guess, the grade is worked out at the end
  const d = r.fol.press(x, m); let b = null, bd = .42; for (const e of r.left) { if (e.u || e.n.midi !== m) continue; const g = Math.abs(x - d - e.t); if (g < bd) { bd = g; b = e; } } if (b) { b.u = 1; if (!b.n.opt) r.got++; tint(b.n, '#1E7A4F'); flash(m, 'ok'); } else flash(m, 'no', 300);
}
function finishPerform(early) {
  const r = run; if (!r || !r.p0) { halt(); return; } const until = early ? (now() - r.p0) / 1000 : undefined; const key = pkey(S.from, S.to); halt();
  if (!r.played.length) { say(Midi.state === 'on' ? 'I didn\'t hear any notes.' : 'I didn\'t hear any notes. Is your piano plugged in and turned on?'); ready2(); return; }
  if (early && until < 1.5) { ready(); return; }
  const g = E.grade(S.score, r.sl, r.played, {speed:r.speed, strict:set.strict, touch:set.touch, until}); result = {...g, tempo:pct(), bpm:bpm(), hand:r.hand, early:!!early}; window.__lastResult = result;
  judge(result, !early && r.hand === 'B');
  S.prog.runs.push({d:Date.now(), f:S.from, t:S.to, h:r.hand, s:pct(), total:g.total, n:g.notes, ti:g.timing, dy:g.dynamics, c:result.clean ? 1 : 0}); if (S.prog.runs.length > 400) S.prog.runs.shift(); saveProg();
  if (S.drill) { const d = S.drill; if (d.bpm !== result.bpm) { d.bpm = result.bpm; d.row = 0; } if (!early && r.hand === 'B') d.row = result.clean ? d.row + 1 : 0; result.drill = {row:d.row, done:d.row >= result.goal}; if (result.drill.done) { S.loop = false; d.row = 0; } }
  S.next = result.known && result.clean && !S.custom && S.pi < S.passages.length - 1 ? 'passage' : null; refresh(); showMarks(g);
  if (S.loop && !early && (S.drill || !result.learned)) { say(`${headline(result)} Again in a moment…`); const s0 = S; r.again = setTimeout(() => { if (S === s0 && !run && S.loop && S.stage === 'T' && !['other', 'tempo'].includes(panelKind)) startPerform(); }, 3200); return; }
  say(headline(result)); resultPanel(); { const e = [...g.missed, ...g.wrong].sort((a, b) => a.t - b.t)[0]; lookAt(e ? e.m : S.from); }
}
function ready2() { S.next = null; refresh(); }
const spell = m => ['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B'][m % 12] + (Math.floor(m / 12) - 1);
const secs = x => { const v = Math.abs(x); return v < 1 ? Math.round(v * 100) / 100 + ' s' : v.toFixed(1) + ' s'; };
function headline(g) {
  const good = t => `<span class="good">${t}</span>`; if (g.early) return 'Graded up to where you stopped.'; if (g.drill && g.clean) return good(g.drill.done ? `You've got ${rangeName(S.from, S.to).replace('B', 'b')} at ${g.bpm} bpm.` : `Clean run ${g.drill.row} of ${g.goal}.`); if (g.learned) return good(`Learned at ${g.bpm} bpm.`);
  if (g.clean) return g.known ? good('Clean, and still learned.') : g.full ? good(`Clean run ${g.streak} of ${g.goal}.`) : good(`Clean at ${g.bpm} bpm.`);
  if (g.slips > g.allowed) { const n = g.missed.length + g.wrong.length; return n ? `${n} of ${g.need} notes to fix.` : `${g.extra.length} extra note${g.extra.length > 1 ? 's' : ''} to leave out.`; }
  return g.timeOk ? 'The notes are right and in time.' : `Right notes, ${g.inTime} of ${g.timed} in time.`;
}
/* Every note against the click, early above the line and late below it. */
function timeGraph(g) {
  if (!g.onsets.length || g.timed < 3) return ''; const bars = g.bars, W0 = Math.max(200, Math.min(wide() ? 344 : innerWidth - 36, 720)), L = 34, per = Math.max(20, (W0 - L - 4) / bars.length), W = L + per * bars.length + 4, H = innerHeight < 640 ? 108 : 132, top = 6, bot = H - 20, mid = (top + bot) / 2, idx = new Map(bars.map((b, i) => [b.m, i]));
  const R = E.clamp(Math.max(...g.onsets.map(o => Math.abs(o.late))) * 1.15, g.band * 2.2, g.band * 4.5), y = v => mid + E.clamp(v / R, -1, 1) * (bot - top) / 2, x = q => { const m = S.score.measureAt(Math.min(q, S.score.totalQ - .001)), M = S.score.measures[m.i]; return L + per * (idx.get(m.i) + .08 + .9 * (q - M.start) / M.len); };
  const pts = g.onsets.filter(o => idx.has(o.m)).map((o, i) => ({o, i, x:x(o.q), y:y(o.late)})), every = Math.ceil(26 / per), n1 = v => v.toFixed(1);
  const sm = pts.map((p, i) => { const v = pts.slice(Math.max(0, i - 1), i + 2).map(z => z.y); return {x:p.x, y:v.reduce((a, b) => a + b, 0) / v.length}; }); let d = ''; sm.forEach((p, i) => { if (!i) d = `M${n1(p.x)} ${n1(p.y)}`; else { const a = sm[i-1], c = (a.x + p.x) / 2; d += `C${n1(c)} ${n1(a.y)} ${n1(c)} ${n1(p.y)} ${n1(p.x)} ${n1(p.y)}`; } });
  const r = pts.length > bars.length * 10 && per < 60 ? 2.5 : 4, off = pts.filter(p => !p.o.ok).length;
  return `<div class="tg"><div class="tgs"><svg width="${n1(W)}" height="${H}" viewBox="0 0 ${n1(W)} ${H}" role="img" aria-label="Timing of each note: ${g.inTime} of ${g.timed} in time, ${off ? 'the rest early or late as marked' : 'none early or late'}">
   ${bars.map((b, i) => b.time ? `<rect class="tb" x="${n1(L + per * i)}" y="${top}" width="${n1(per)}" height="${bot - top}"/>` : '').join('')}<rect class="ok" x="${L}" y="${n1(y(-g.band))}" width="${n1(W - L - 4)}" height="${n1(y(g.band) - y(-g.band))}"/><line class="ax" x1="${L}" x2="${n1(W - 4)}" y1="${n1(mid)}" y2="${n1(mid)}"/>
   ${bars.map((b, i) => `${i ? `<line class="bl" x1="${n1(L + per * i)}" x2="${n1(L + per * i)}" y1="${top}" y2="${bot}"/>` : ''}${i % every === 0 ? `<text x="${n1(L + per * i + 3)}" y="${H - 6}">${esc(label(b.m))}</text>` : ''}`).join('')}
   <path class="you" d="${d}"/>${pts.map(p => `<circle class="${p.o.ok ? '' : 'off'}" cx="${n1(p.x)}" cy="${n1(p.y)}" r="${r}"/>`).join('')}
   <text x="0" y="${top + 11}">Early</text><text x="0" y="${bot - 3}">Late</text></svg></div>
   <p class="quiet" id="tgsay">${g.inTime} of ${g.timed} in time, within ${secs(g.band)}. Tap a dot to see it.</p></div>`;
}
function graphTap(e) { const s = e.target.closest && e.target.closest('.tgs svg'); if (!s || !result) return; const b = s.getBoundingClientRect(), X = e.clientX - b.left, Y = e.clientY - b.top; let best = null, bd = 900; s.querySelectorAll('circle').forEach((c, i) => { const d = (c.cx.baseVal.value - X) ** 2 + ((c.cy.baseVal.value - Y) * .5) ** 2; if (d < bd) { bd = d; best = [c, i]; } }); if (!best) return;
  s.querySelectorAll('.sel').forEach(c => c.classList.remove('sel')); best[0].classList.add('sel'); const o = result.onsets.filter(o => result.bars.some(b => b.m === o.m))[best[1]]; $('#tgsay').textContent = `Bar ${label(o.m)}, ${o.es.map(x => x.n.name).join(' ')}: ${o.ok ? 'in time' : (Math.abs(o.late) < .1 ? Math.round(Math.abs(o.late) * 100) / 100 + ' s' : secs(o.late)) + (o.late < 0 ? ' early' : ' late')}.`; }
/* Up to three stretches to drill, the worst first. Neighbouring trouble is one stretch, and a stretch is never more than half the passage. */
function drills(g) {
  if (g.clean) return []; const n = S.to - S.from + 1, most = E.clamp(Math.ceil(n / 2), 1, 4), at = new Map(); if (n < 2) return [];
  for (const b of g.bars) { const slips = b.missed.length + b.wrong.length + b.extra.length; if (slips || b.time) at.set(b.m, {slips, why:slips ? 'notes' : b.time, w:slips * 2 + (b.time ? 1.5 : 0)}); }
  const out = []; while (out.length < 3 && at.size) { let best = null; for (const a of at.keys()) for (let z = a; z < a + most; z++) { if (!at.has(z)) continue; let w = 0, holes = 0; for (let m = a; m <= z; m++) { const x = at.get(m); if (x) w += x.w; else holes++; } if (holes > 1) continue; w -= holes * 1.5 + (z - a) * .1; if (!best || w > best.w + 1e-9) best = {a, b:z, w}; }
    const xs = []; for (let m = best.a; m <= best.b; m++) if (at.has(m)) { xs.push(at.get(m)); at.delete(m); } const slips = xs.reduce((s, x) => s + x.slips, 0), ways = new Set(xs.map(x => x.why)); out.push({a:best.a, b:best.b, slips, why:slips ? 'notes' : ways.size > 1 ? 'uneven' : xs[0].why}); }
  return out;
}
function showMarks(g) {
  clearMarks(); const COL = {ok:'#1E7A4F', bad:'#BE2F37'};
  for (const e of g.exp) { if (e.opt) { if (e.p) tint(e.n, COL.ok); continue; } if (e.p) tint(e.n, COL.ok); else { tint(e.n, COL.bad); const d = drawn(e.n)[0]; if (d) mark(d.ch, d.x, d.y + (e.n.hand === 'L' ? 17 : -17), e.wrong ? 'wrong' : 'miss', e.wrong ? spell(e.wrong.midi) : '✕'); } }
  for (const b of g.bars) { const M = S.score.measures[b.m], a = xOf(M.start + .001); if (!a) continue; const s = a.ch.systems[a.sys]; const t = b.time || ''; const y = Math.max(8, s.top - 14); if (t) { const k = mark(a.ch, a.x, y, 'time', t); k.style.transform = 'translate(-6px,-50%)'; } }
}
function lookAt(m) { const p = xOf(S.score.measures[m].start + .001), paper = $('#paper'); if (!p) return; const s = p.ch.systems[p.sys]; if (S.mode === 'line') glide(paper, 'scrollLeft', m === S.from ? 0 : p.ch.el.offsetLeft + p.x - 60); else glide(paper, 'scrollTop', p.ch.el.offsetTop + s.top - 40); }
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
const barsSay = ms => { ms = [...new Set(ms)].sort((a, b) => a - b); const o = []; for (let i = 0; i < ms.length;) { let j = i; while (ms[j + 1] === ms[j] + 1) j++; o.push(j > i ? `${label(ms[i])}–${label(ms[j])}` : label(ms[i])); i = j + 1; } return (ms.length > 1 ? 'bars ' : 'bar ') + list(o.slice(0, 5)) + (o.length > 5 ? ' and more' : ''); };
function advice(g) {
  const out = [];
  if (g.missed.length) out.push(`Missed ${g.missed.length} note${g.missed.length > 1 ? 's' : ''}, in ${barsSay(g.missed.map(e => e.m))}.`);
  if (g.wrong.length) { const e = g.wrong[0]; out.push(g.wrong.length === 1 ? `In bar ${label(e.m)} you played ${spell(e.wrong.midi)} instead of ${e.n.name}.` : `${g.wrong.length} wrong notes, in ${barsSay(g.wrong.map(e => e.m))}. The first was ${spell(e.wrong.midi)} for ${e.n.name}.`); }
  if (g.extra.length) out.push(`${g.extra.length} extra note${g.extra.length > 1 ? 's' : ''}, in ${barsSay(g.extra.map(p => p.m).filter(x => x !== undefined))}.`);
  if (g.timing !== null) {
    const all = g.bars.filter(b => b.time), ear = all.filter(b => b.time === 'early'), lat = all.filter(b => b.time === 'late'), n = g.bars.length;
    if (Math.abs(g.pace) > .025 && n > 1) out.push(g.pace < 0 ? `You sped up as you went, about ${Math.round(-g.pace * 100)}% faster than the click.` : `You slowed down as you went, about ${Math.round(g.pace * 100)}% slower than the click.`);
    else if (lat.length > 1 && lat.length >= n * .7) out.push(`You were behind the click by about ${secs(g.late)} throughout.${g.uneven < .03 && (Player.on() ? set.latP : set.latency) === null ? ' If it felt on the beat to you, measure the click delay in settings.' : ''}`);
    else if (ear.length > 1 && ear.length >= n * .7) out.push(`You were ahead of the click by about ${secs(g.late)} throughout.`);
    else { if (ear.length) out.push(`Ahead of the click in ${barsSay(ear.map(b => b.m))}.`); if (lat.length) out.push(`Behind the click in ${barsSay(lat.map(b => b.m))}.`); }
    if (g.uneven > .055) out.push('The notes inside the beat were uneven. A slower speed helps with that.');
  }
  if (g.dynamics !== null) {
    const loud = g.bars.filter(b => b.dynDir === 'loud'), soft = g.bars.filter(b => b.dynDir === 'soft'); const f = (a, w) => { const b = a[0]; return `Too ${w} in ${barsSay(a.map(x => x.m))}: written ${E.levelName(b.want)}, played about ${E.levelName(b.level)}.`; };
    if (loud.length) out.push(f(loud, 'loud')); if (soft.length) out.push(f(soft, 'soft')); const flat = g.hair.filter(h => !h.ok); if (flat.length) out.push(`The ${flat[0].dir > 0 ? 'crescendo' : 'diminuendo'} in bar ${label(flat[0].m)} didn't come through${flat.length > 1 ? `, and ${flat.length - 1} more` : ''}.`);
  } else out.push('No loudness grade here, because the score doesn\'t mark any near these bars.');
  return out;
}
function resultPanel() {
  const g = result, C = v => v === null ? 'var(--line)' : v >= 85 ? 'var(--good)' : v >= 60 ? 'var(--warn)' : 'var(--bad)', box = (v, n) => `<div style="--v:${v || 0};--c:${C(v)}"><b>${v === null ? '–' : v}</b>${n}</div>`;
  const dr = drills(g), up = Math.round(written().bpm * Math.min(100, S.tempo + 10) / 100), whole = !g.early && g.hand === 'B', dots = whole && !g.known && !g.drill ? `<p class="goal"><span aria-hidden="true">${Array.from({length:g.goal}, (_, i) => `<i class="${i < g.streak ? 'y' : ''}"></i>`).join('')}</span>${g.full ? (g.clean ? `${g.goal - g.streak} more in a row to learn it.` : `Learned takes ${g.goal === 1 ? 'one clean run' : g.goal + ' clean runs in a row'}.`) : `Learned counts at ${fullBpm()} bpm.`}</p>` : '';
  const next = g.known && g.clean && !S.custom && S.pi < S.passages.length - 1, step = g.clean && !g.full && !g.drill;
  panel('result', `<h3>${headline(g)}</h3>${dots}<div class="scores">${box(g.notes, 'Notes')}${box(g.timing, 'Timing')}${box(g.dynamics, 'Dynamics')}</div>${timeGraph(g)}
   ${dr.length ? `<h4>Practice next</h4>${dr.map(o => `<div class="row"><div>${esc(rangeName(o.a, o.b))}<small>${o.slips ? `${o.slips} note${o.slips > 1 ? 's' : ''} to fix` : {early:'Early', late:'Late', uneven:'Uneven'}[o.why]}</small></div><button class="btn" data-drill="${o.a}-${o.b}">Drill it</button></div>`).join('')}` : ''}
   <ul class="advice">${advice(g).map(a => `<li>${esc(a)}</li>`).join('')}</ul>
   <div class="acts foot"><button class="btn ${next || step || g.drill && g.drill.done ? '' : 'primary'}" data-act="again">Again</button>${step ? `<button class="btn primary" data-act="up">Go up to ${up} bpm</button>` : ''}${S.drill ? `<button class="btn ${g.drill && g.drill.done ? 'primary' : ''}" data-act="drillback">Back to ${esc(rangeName(...S.drill.home).replace('B', 'b'))}</button>` : ''}${next ? '<button class="btn primary" data-act="next">Next passage</button>' : ''}</div>`, true);
}

/* ================= panels ================= */
let panelKind = null, lastFocus = null;
function panel(kind, html, clear) { panelKind = kind; $('#panel-body').innerHTML = html; const p = $('#panel'); p.classList.toggle('result', kind === 'result'); if (p.hidden) lastFocus = document.activeElement; p.hidden = false; const s = $('#scrim'); s.hidden = kind === 'result' && !wide() ? false : false; s.classList.toggle('clear', !!clear); s.style.background = clear ? 'none' : ''; $('#panel-body').scrollTop = 0; $('#panel .close').focus({preventScroll:true}); }
function closePanel() { if ($('#panel').hidden) return; $('#panel').hidden = true; $('#scrim').hidden = true; if (Metro.src === 'try') Metro.stop(); if (panelKind === 'cal') Midi.listeners.clear(); panelKind = null; if (calib) { calib.stop(); calib = null; } if (lastFocus && lastFocus.isConnected) lastFocus.focus({preventScroll:true}); }
const LEVEL = ['', 'easy', 'medium', 'hard'], steps = l => `<span class="steps" data-l="${l}" aria-hidden="true"><i></i><i></i><i></i></span>`, cap = s => s[0].toUpperCase() + s.slice(1);
function mapPanel() {
  const n = S.score.measures.length, D = S.diff = S.diff || E.difficulty(S.score);
  panel('map', `<h3>Choose bars</h3><div class="map">${S.score.measures.map((m, i) => `<button class="m${lv(i)} ${i >= S.from && i <= S.to ? 'in' : ''}" data-bar="${i}" aria-label="${esc(['Bar ' + m.label, LEVEL[D[i].level], ['', 'one hand done', 'both hands done', 'clean at a slower speed', 'learned'][lv(i)]].filter(Boolean).join(', '))}">${esc(m.label)}${D[i].level ? steps(D[i].level) : ''}</button>`).join('')}</div>
   <div class="legend"><span><i></i>New</span><span><i class="m1"></i>One hand</span><span><i class="m2"></i>Both hands</span><span><i class="m3"></i>Clean, slower</span><span><i class="m4"></i>Learned</span></div>
   <div class="legend lvs">${[1, 2, 3].map(l => `<span>${steps(l)}${cap(LEVEL[l])}</span>`).join('')}</div>
   <p class="quiet" id="pick">Tap a first bar, then a last bar, to practice your own range.</p>
   <div class="acts"><button class="btn" data-range="0-${n - 1}">Whole piece</button><button class="btn" data-act="editpass">Change passages</button></div>
   <h4>Passages</h4><div class="plist">${S.passages.map((p, i) => { const d = passDone(p[0], p[1]); return `<button class="p ${!S.custom && i === S.pi ? 'here' : ''}" data-pass="${i}"><span class="pn">${rangeName(p[0], p[1])}</span><span class="pl">${(l => steps(l) + cap(LEVEL[l]))(E.rangeLevel(D, p[0], p[1]))}</span><span class="dots" aria-label="${STAGES.filter(s => d[s[0]]).length} of 5 steps done">${STAGES.map(s => `<i class="${d[s[0]] ? 'y' : ''}"></i>`).join('')}</span></button>`; }).join('')}</div>`);
}
let pickA = null;
function pickBar(i) { if (pickA === null) { pickA = i; document.querySelectorAll('.map button').forEach((b, k) => b.classList.toggle('in', k === i)); $('#pick').innerHTML = `From bar ${esc(label(i))}. Now tap the last bar, or tap it again for just this one.`; } else { const a = Math.min(pickA, i), b = Math.max(pickA, i); pickA = null; setRange(a, b); } }
function editPassages() {
  panel('other', `<h3>Change passages</h3><p class="quiet" style="margin-bottom:10px">Type the bars for each passage, or split the piece for you.</p><textarea id="plist" aria-label="Passages">${S.passages.map(p => p[0] === p[1] ? label(p[0]) : `${label(p[0])}-${label(p[1])}`).join(', ')}</textarea>
   <div class="acts">${[2, 4, 8].map(n => `<button class="btn" data-split="${n}">Every ${n} bars</button>`).join('')}<button class="btn" data-split="0">By phrase</button></div><div class="acts"><button class="btn primary" data-act="savepass">Save passages</button></div>`);
}
function savePassages() {
  const {out, bad} = readPassages($('#plist').value); if (bad) { toast(`I can't read "${bad}". Use bars from ${label(0)} to ${label(S.score.measures.length - 1)}, like 5-10.`); return; }
  if (!out.length) { toast('Type at least one passage.'); return; } S.passages = S.prog.passages = out; goPassage(0); toast(`Saved ${out.length} passages.`);
}
function readPassages(text) {
  const idx = Object.fromEntries(S.score.measures.map((m, i) => [m.label, i])), out = []; for (const part of text.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean)) { const m = part.match(/^(\S+?)\s*(?:[-–—]|to)\s*(\S+)$/) || [0, part, part]; const a = idx[m[1]], b = idx[m[2]]; if (a === undefined || b === undefined || b < a) return {bad:part}; out.push([a, b]); }
  return {out};
}
/* Passage plans already worked out for two pieces. Only bar numbers are kept here, never the music. */
const PLANS = [
  {name:/interstellar/i, bars:113, list:'1-4, 5-10, 11-14, 15-19, 20-26, 27-30, 31-34, 35-38, 39-42, 43-46, 47-50, 51-54, 55-58, 59-62, 63-66, 67-70, 71-75, 76-79, 80-83, 84-86, 87-90, 91-94, 95-99, 100-103, 104-107, 108-111, 112-113'},
  {name:/nocturne/i, bars:64, list:'1-4, 5-8, 9-12, 13-16, 17-20, 21-24, 25-28, 29-32, 33-38, 39-43, 44-45, 46-49, 50-52, 53-56, 57, 58, 59-60, 61-64'}
];
const seg = (k, opts, v) => `<div class="seg" role="group">${opts.map(([x, n]) => `<button data-set="${k}" data-v="${x}" aria-pressed="${String(v) === String(x)}">${n}</button>`).join('')}</div>`;
function settingsPanel() {
  const t = Midi.state === 'on';
  panel('settings', `<h3>Settings</h3>
   <div class="row"><div>Hand<small>For Listen and In time</small></div>${seg('hand', [['L', 'Left'], ['B', 'Both'], ['R', 'Right']], S.hand)}</div>
   <div class="row"><div>Play the other hand<small>When you play one hand in time</small></div>${seg('other', [[false, 'Off'], [true, 'On']], set.other)}</div>
   <div class="row"><div>Show the next keys</div>${seg('hints', [['always', 'Always'], ['slip', 'If stuck'], ['never', 'Never']], set.hints)}</div>
   <div class="row"><div>Grading<small>In time means within ${{relaxed:'0.09', normal:'0.06', strict:'0.04'}[set.strict]} s</small></div>${seg('strict', [['relaxed', 'Relaxed'], ['normal', 'Normal'], ['strict', 'Strict']], set.strict)}</div>
   <div class="row"><div>Learned after<small>Clean runs in a row at full tempo</small></div>${seg('needRuns', [1, 2, 3].map(x => [x, x]), runsNeeded())}</div>
   <div class="row"><div>Bars in a row<small>Fewer bars, larger notes</small></div>${seg('perRow', [1, 2, 3, 4, 5, 6].map(x => [x, x]), set.layout === 'line' ? '' : perRow())}</div>
   <div class="row"><div>Notation</div>${seg('layout', [['auto', 'Rows'], ['line', 'One long line']], set.layout)}</div>
   ${set.layout === 'line' ? `<div class="row"><div>Line size</div>${seg('size', [['0.8', 'Small'], ['1', 'Medium'], ['1.25', 'Large']], set.size)}</div>` : ''}
   <div class="row"><div>On-screen keys</div>${seg('keys', [[true, 'Show'], [false, 'Hide']], set.keys)}</div>
   <div class="row"><div>Play examples through<small>${t ? 'Your piano can play them itself' : 'This device is used until your piano is heard'}</small></div>${seg('soundOut', [['phone', 'This device'], ['piano', 'Piano']], set.soundOut)}</div>
   <h4>Match it to your piano</h4>
   <div class="row"><div>Click delay<small>${(Player.on() ? set.latP : set.latency) === null ? 'Not measured yet' : Math.round(Player.on() ? set.latP : set.latency) + ' ms'}</small></div><button class="btn" data-act="cal-time">Measure</button></div>
   <div class="row"><div>Your touch<small>${set.touch ? `Soft ${set.touch.soft}, medium ${set.touch.mid}, loud ${set.touch.loud}` : 'Using typical values'}</small></div><button class="btn" data-act="cal-touch">Measure</button></div>
   <div class="row"><div>Piano and sound check<small>See what your piano sends, and test the sound</small></div><button class="btn" data-act="midi">Open</button></div>
   <h4>Your data</h4><p class="quiet">Scores and progress are kept only in this browser. A backup file holds both. To bring one back, open it with Add a score.</p>${PREVIEW ? '' : '<div class="acts"><button class="btn" data-act="backup">Save a backup</button></div>'}
   <details style="margin-top:20px"><summary>How notes are judged</summary><ul class="advice" style="margin-top:8px"><li>Tied notes are one press. Note lengths and pedal are not graded.</li><li>Grace notes, trills and turns are welcome but never required.</li><li>After a long free run or a fermata, timing starts afresh from where you come back in.</li><li>Dynamics are graded only near written marks.</li><li>Repeats are not followed. You play straight through.</li></ul></details>
   <details><summary>Credits and licenses</summary><p class="quiet" style="margin:8px 0">Notation is drawn by OpenSheetMusicDisplay 3.0.0, which includes VexFlow (MIT) and JSZip (MIT).</p><pre id="lic"></pre></details>`);
  $('#lic').textContent = window.__LICENSE || '';
}
let sndNote = '', sndReport = '', testing = null;
/* Three sounds by three routes, so what is heard shows where it goes quiet: the phone's own player, a bare beep, and the full piano sound. */
const beepWav = (() => { const sr = 8000, n = 3600, b = new Uint8Array(44 + n), w = (o, t) => [...t].forEach((c, i) => { b[o + i] = c.charCodeAt(0); }), d = new DataView(b.buffer); w(0, 'RIFF'); d.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, sr, true); d.setUint32(28, sr, true); d.setUint16(32, 1, true); d.setUint16(34, 8, true); w(36, 'data'); d.setUint32(40, n, true); for (let i = 0; i < n; i++) b[44 + i] = 128 + 90 * Math.sin(2 * Math.PI * 440 * i / sr) * Math.min(1, i / 80, (n - i) / 400); let t = ''; for (const x of b) t += String.fromCharCode(x); return 'data:audio/wav;base64,' + btoa(t); })();
function sndShow(t) { sndNote = t; const e = $('#snd'); if (e) e.textContent = t; const r = $('#sndrep'); if (r) { r.textContent = sndReport; r.hidden = !sndReport; } }
async function testSound(fresh) {
  if (run) { halt(); const k = panelKind; if (S) ready(); panelKind = k; } Metro.stop(); const id = testing = {}, mine = () => testing === id && !$('#panel').hidden; sndReport = '';
  let el = 'started'; try { const a = new Audio(beepWav); a.play().then(() => { el = 'played'; }, e => { el = 'refused: ' + (e.name || e); }); } catch (e) { el = 'failed: ' + (e.name || e); }
  if (fresh) { Sound.stale = true; set.plain = false; saveSet(); } Sound.err = fresh ? '' : Sound.err; const c = Sound.start(); if (!c) { sndShow('This browser has no sound for pages.'); return; }
  Player.wake(); sndShow('1 of 4: one low beep'); const up = await Sound.alive(); await wait(750); if (!mine()) return;
  const listen = async (node, ms) => { const an = c.createAnalyser(), buf = new Float32Array(an.fftSize); node.connect(an); let p = 0; const t0 = now(); while (now() - t0 < ms) { an.getFloatTimeDomainData(buf); for (const v of buf) { if (v !== v) { p = NaN; break; } p = Math.max(p, Math.abs(v)); } if (p !== p) break; await wait(25); } try { node.disconnect(an); } catch (e) {} return p; };
  sndShow('2 of 4: one high beep'); let p2 = 0, p3 = 0; try { const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + .05; o.frequency.value = 880; g.gain.value = .4; o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + .4); p2 = await listen(g, 900); } catch (e) { Sound.oops(e); } if (!mine()) return;
  const four = async () => { const t = c.currentTime + .05; [60, 64, 67, 72].forEach((m, i) => Sound.note(m, 88, t + i * .22, t + 1.7)); return listen(Sound.end, 1900); };
  sndShow('3 of 4: four piano notes'); try { p3 = await four(); if (up && p2 > .05 && !(p3 > .01)) { set.plain = true; saveSet(); Sound.simple(); p3 = await four(); } } catch (e) { Sound.oops(e); } if (!mine()) return;
  sndShow('4 of 4: four clicks'); let p4 = 'no'; try { const x = await Player.make(2.2, async s => { for (let i = 0; i < 4; i++) s.tick(.15 + i * .45, i === 0); }); if (!mine()) return; if (await Player.play(x)) p4 = 'yes'; await wait(1900); Player.stop(); } catch (e) { Sound.oops(e); } if (!mine()) return;
  const t1 = c.currentTime; await wait(120); const lv = x => x !== x ? 'broken' : x.toFixed(2), as = navigator.audioSession;
  sndReport = [`Version ${VERSION}`, `Microphone used: ${Sound.used ? 'yes' : 'no'}`, `Sound: ${c.state}, clock ${c.currentTime > t1 ? 'moving' : 'stopped'}`, `States: ${Sound.past.join(' > ')}`, `Rate: ${c.sampleRate} Hz, started ${Sound.made}x`, `Levels: beep ${lv(p2)}, notes ${lv(p3)}`, `Gains: ${[Sound.out, Sound.lim, Sound.end].map(n => n.gain ? +n.gain.value.toFixed(2) : 'limiter').join(', ')}, click ${set.clickVol}`, `Path: ${set.plain ? 'simple' : 'normal'}, examples: ${Midi.out() ? 'piano' : 'this device'}`, `Phone player: ${el}, clicks ${p4}, in use: ${Player.on() ? 'yes' : 'no'}`, `Session: ${as ? [as.type, as.state].filter(Boolean).join(', ') : 'not offered'}`, `Last error: ${Sound.err || 'none'}`].join('\n');
  sndShow(Player.on() ? 'Which did you hear: 1 the low beep, 2 the high beep, 3 the four notes, 4 the four clicks? Listen and the metronome use the same way as the clicks now.' : 'Which did you hear: 1 the low beep, 2 the high beep, 3 the four notes, 4 the four clicks? If 2 and 3 were silent, tap the button below.'); { const b = $('#sndsw'); if (b) b.hidden = Player.on(); } { const r = $('#sndrep'); if (r) r.scrollIntoView({block:'end'}); }
}
function restartSound() { return testSound(true); }
async function copyReport() { try { await navigator.clipboard.writeText(Midi.report() + (sndReport ? '\n' + sndReport : '')); toast('Copied.'); } catch (e) { const r = document.createRange(); r.selectNodeContents($(sndReport ? '#sndrep' : '#midirep') || $('#panel-body')); const g = getSelection(); g.removeAllRanges(); g.addRange(r); toast('Press and hold the report to copy it.'); } }
function midiPanel(update) {
  const ins = Midi.inputs(), on = Midi.state === 'on', no = Midi.state === 'unsupported', log = 'user-select:text;-webkit-user-select:text;min-height:0;font-size:12.5px';
  const h = `<h3>${midiHead()}</h3><p>${on ? esc(Midi.name || 'MIDI keyboard') + ' is ready. Press a few keys to check.' : midiHelp()}</p><div class="log" style="margin-top:12px">${Midi.log.length ? Midi.log.map(l => `${spell(l.m).padEnd(4)} loudness ${String(l.v).padStart(3)}`).join('\n') : 'Nothing heard yet.'}</div>
   ${on || no ? '' : '<div class="acts"><button class="btn primary" data-act="rescan">Look for the piano again</button></div>'}
   ${ins.length > 1 ? `<div class="row" style="margin-top:12px"><div>Listen to</div><select id="inp"><option value="all">Everything</option>${ins.map(i => `<option value="${esc(i.id)}" ${set.input === i.id ? 'selected' : ''}>${esc(i.name || 'Input')}</option>`).join('')}</select></div>` : ''}
   ${no ? '' : `<h4>What arrives</h4><div class="log" id="midirep" style="${log}">${esc(Midi.report())}</div>`}
   <h4>Sound</h4><div class="acts" style="margin-top:0"><button class="btn" data-act="testsound">Test the sound</button><button class="btn" data-act="restartsound">Restart the sound</button></div><p id="snd" style="margin-top:12px">${esc(sndNote)}</p><div class="log" id="sndrep" style="margin-top:10px;${log}" ${sndReport ? '' : 'hidden'}>${esc(sndReport)}</div>
   <div class="acts"><button class="btn primary" id="sndsw" data-act="useplayer" ${sndReport && !Player.on() ? '' : 'hidden'}>I didn\'t hear them all</button><button class="btn" id="sndcopy" data-act="copyreport">Copy the report</button></div><p class="quiet" style="margin-top:12px">Version ${VERSION}</p>`;
  if (update && panelKind === 'midi') { if (document.activeElement && document.activeElement.id === 'inp') return; $('#panel-body').innerHTML = h; } else panel('midi', h);
}
let calib = null;
async function calTime() {
  halt(); const pl = Player.on(), beat = .7, n = 12, d = []; let c0, p0; if (pl) Player.wake(); if (!await prepare()) { Sound.stale = true; toast('The sound didn\'t start. Tap Measure again.'); return; }
  if (pl) { const x = await Player.make(n * beat + 1.2, async s => { for (let i = 0; i < n; i++) s.tick(.6 + i * beat, i % 4 === 0); }); if (!await Player.play(x)) { toast('The sound didn\'t start. Tap Measure again.'); return; } p0 = now() + (.6 - Player.time()) * 1000; } else { c0 = Sound.ctx.currentTime + .6; p0 = now() + .6 * 1000; }
  panel('cal', '<h3>Measure the click delay</h3><p>Press any key along with each click, twelve times.</p><p class="log" id="cal" style="margin-top:12px;min-height:0">0 of 12</p>');
  if (!pl) for (let i = 0; i < n; i++) Sound.tick(c0 + i * beat, i % 4 === 0); const f = (m, v, t) => { const x = (t - p0) / 1000, i = Math.round(x / beat), e = x - i * beat; if (i >= 0 && i < n && Math.abs(e) < .33) { d.push(e * 1000); const c = $('#cal'); if (c) c.textContent = `${d.length} of 12`; } };
  Midi.listeners.add(f); const tm = setTimeout(() => { Midi.listeners.delete(f); calib = null; if (d.length < 5) { panel('cal', '<h3>Not enough presses</h3><p>I heard ' + d.length + '. Try again and press a key on every click.</p><div class="acts"><button class="btn primary" data-act="cal-time">Try again</button></div>'); return; } const ms = E.clamp(E.median(d.slice(1)), -50, 400); set[pl ? 'latP' : 'latency'] = ms; saveSet(); settingsPanel(); toast(`Click delay set to ${Math.round(ms)} ms.`); }, (n * beat + .8) * 1000);
  calib = {stop() { clearTimeout(tm); Midi.listeners.delete(f); Sound.hush(); Player.stop(); }};
}
function calTouch() {
  halt(); const st = [['soft', 'softly, like p'], ['mid', 'at a comfortable middle, like mf'], ['loud', 'strongly, like f']], got = {}; let k = 0, v = [];
  const show = () => { panel('cal', `<h3>Measure your touch</h3><p>Play 6 notes ${st[k][1]}.</p><p class="log" style="margin-top:12px;min-height:0">${v.length} of 6</p>`); };
  const f = (m, vel) => { v.push(vel); if (v.length >= 6) { got[st[k][0]] = Math.round(E.median(v)); v = []; k++; if (k === 3) { Midi.listeners.delete(f); calib = null; if (got.soft + 4 < got.mid && got.mid + 4 < got.loud) { set.touch = got; saveSet(); settingsPanel(); toast('Loudness now matches your touch.'); } else panel('cal', '<h3>Those sounded too alike</h3><p>Make the soft, medium and strong notes clearly different.</p><div class="acts"><button class="btn primary" data-act="cal-touch">Try again</button></div>'); return; } } show(); };
  Midi.listeners.add(f); calib = {stop() { Midi.listeners.delete(f); }}; show();
}
const UNITS = {4:'whole notes', 3:'dotted half notes', 2:'half notes', 1.5:'dotted quarter notes', 1:'quarter notes', .75:'dotted eighth notes', .5:'eighth notes', .25:'sixteenth notes'};
function tempoPanel() {
  panel('tempo', `<h3>Speed and metronome</h3>
   <div class="bpm"><button class="btn" data-act="slower" aria-label="1 slower">−</button><label><input id="bpm" type="number" inputmode="numeric" min="${bpmMin()}" max="${bpmMax()}" aria-label="Beats a minute"><span>bpm</span></label><button class="btn" data-act="faster" aria-label="1 faster">+</button></div>
   <p id="tv" style="text-align:center"></p><input type="range" id="trange" min="${bpmMin()}" max="${bpmMax()}" step="1" aria-label="Speed">
   <div class="acts">${[50, 70, 85, 100].map(x => `<button class="btn" data-tempo="${x}">${x === 100 ? 'Written' : x + '%'}</button>`).join('')}</div>
   <div class="row" style="margin-top:16px"><div>Metronome<small id="mt"></small></div><button class="toggle" id="p-click" data-act="click"></button></div>
   <div class="row vol"><label for="cvol">Metronome volume</label><input type="range" id="cvol" min="0" max="100" step="5" value="${Math.round(Sound.vol() * 100)}"></div>
   <div class="acts"><button class="btn" id="p-try" data-act="metro"></button></div>`); tempoSync();
}
function tempoSync(typing) {
  const w = written(), b = $('#bpm'); if (!b) return; if (!typing) b.value = bpm(); $('#trange').value = bpm(); $('#tv').textContent = `${pct()}% of the written ${Math.round(w.bpm)}, in ${UNITS[w.unit] || 'beats'}`;
  $('#mt').textContent = `${w.beats} clicks a bar in ${w.sig}, the first one higher${Math.abs(w.unit - w.beatQ) > .01 ? `. Each click is ${(UNITS[w.beatQ] || 'beats').replace(/s$/, '').replace(/^/, 'a ')}, ${Math.round(60 / w.beat * S.tempo / 100)} a minute` : ''}.`;
  const on = clickOn(), p = $('#p-click'); p.setAttribute('aria-pressed', on); p.textContent = on ? 'On' : 'Off'; p.setAttribute('aria-label', 'Metronome ' + (on ? 'on' : 'off')); $('#p-try').textContent = Metro.src === 'try' ? 'Stop the metronome' : 'Play the metronome alone';
}
function setTempo(v, typing) { S.tempo = E.clamp(v, 5, 200); S.prog.tempo = S.tempo; saveProg(); if (run && run.kind !== 'learn') { halt(); const k = panelKind; ready(); panelKind = k; } refresh(); if (panelKind === 'tempo') tempoSync(typing); }
/* Hold minus or plus to keep going. */
let held = null; const letGo = () => { if (held) { clearTimeout(held.t); clearInterval(held.i); const h = held; held = null; if (h.n) { skipClick = h.b; setTimeout(() => { skipClick = null; }, 350); } } }; let skipClick = null;
document.addEventListener('pointerdown', e => { const b = e.target.closest && e.target.closest('[data-act=slower],[data-act=faster]'); if (!b || !S) return; letGo(); const h = held = {b, n:0}, d = b.dataset.act === 'faster' ? 1 : -1; h.t = setTimeout(() => { h.i = setInterval(() => { h.n++; setBpm(bpm() + d); }, 75); }, 420); });
for (const x of ['pointerup', 'pointercancel', 'blur']) addEventListener(x, letGo);

/* ================= taps ================= */
const acts = {
  library:showLibrary, midi:() => { sndNote = ''; sndReport = ''; Midi.scan(); midiPanel(); Midi.refresh(Midi.acc ? 'auto' : 'asked').then(() => { if (panelKind === 'midi') midiPanel(true); }); }, testsound:() => testSound(), restartsound:restartSound, useplayer:() => { Player.use(true); $('#sndsw').hidden = true; toast('Listen and the metronome now play another way. Try Listen again.', 4500); }, copyreport:copyReport, rescan:async () => { await Midi.refresh('asked'); midiPanel(true); toast(Midi.state === 'on' || Midi.state === 'found' ? 'Found ' + Midi.name + '.' : 'No piano found yet. Check that it is on and the cable is in all the way.'); }, settings:settingsPanel, close:closePanel, map:() => { pickA = null; halt(); mapPanel(); },
  prev:() => goPassage(S.pi - 1), next:() => S.drill ? drillBack() : goPassage(S.custom ? S.pi : S.pi + 1), drillback:drillBack, slower:() => setBpm(bpm() - 1), faster:() => setBpm(bpm() + 1), tempo:tempoPanel, loop:() => { S.loop = !S.loop; refresh(); }, click:toggleClick, metro:() => { if (Metro.src === 'try') Metro.stop(); else { if (run) { halt(); const k = panelKind; ready(); panelKind = k; } Metro.start('try', () => S.from); } tempoSync(); },
  go:() => { if (run && run.kind === 'follow') { stopFollow(); return; } if (run) { run.kind === 'perform' ? finishPerform(true) : (halt(), ready()); return; } if (S.next === 'stage') { setStage(nextStage()); return; } if (S.next === 'passage') { goPassage(S.pi + 1); return; } S.stage === 'listen' ? startListen() : S.stage === 'T' ? startPerform() : startLearn(); },
  follow:startFollow, unfollow:stopFollow, again:() => { closePanel(); startPerform(); }, up:() => { setTempo(Math.min(100, S.tempo + 10)); closePanel(); startPerform(); }, editpass:editPassages, savepass:savePassages, 'cal-time':calTime, 'cal-touch':calTouch, backup, demo:async () => openScore(await addXml(demoXml(), 'Example'))
};
document.addEventListener('click', graphTap); $('#paper').addEventListener('click', followTap); for (const x of ['touchmove', 'wheel']) $('#paper').addEventListener(x, () => { if (run && run.kind === 'follow') { run.free = now() + 8000; gl = null; } }, {passive:true}); // scrolling by hand gets a while to itself
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (e.target.id === 'scrim') { closePanel(); return; } if (!b) return; if (skipClick === b) { skipClick = null; return; } const d = b.dataset;
  try {
    if (d.act) await acts[d.act](); else if (d.open) await openScore(d.open);
    else if (d.del) { if (b.classList.contains('sure')) { await Store.del('scores', d.del); await Store.del('progress', d.del); showLibrary(); } else { b.classList.add('sure'); b.style.color = 'var(--bad)'; toast('Tap the bin again to remove this score and its progress.'); setTimeout(() => { b.classList.remove('sure'); b.style.color = ''; }, 3500); } }
    else if (d.stage) { if (d.stage === 'listen' && S.stage === 'listen' && !run) startListen(); else setStage(d.stage); } else if (d.pass) await goPassage(+d.pass); else if (d.bar) pickBar(+d.bar); else if (d.range) { const [f, t] = d.range.split('-').map(Number); await setRange(f, t); }
    else if (d.drill) await drill(...d.drill.split('-').map(Number)); else if (d.split) $('#plist').value = (+d.split ? E.autoPassages(S.score, +d.split) : S.phrases).map(p => p[0] === p[1] ? label(p[0]) : `${label(p[0])}-${label(p[1])}`).join(', '); else if (d.tempo) setTempo(+d.tempo);
    else if (d.set) { let v = d.v === 'true' ? true : d.v === 'false' ? false : d.v; if (d.set === 'hand') { S.hand = v; if (S.stage !== 'listen') S.stage = 'T'; } else { set[d.set] = v; saveSet(); } b.parentNode.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); if (d.set === 'perRow') set.layout = 'auto'; if (['perRow', 'layout', 'strict'].includes(d.set)) settingsPanel(); if (['perRow', 'layout', 'size'].includes(d.set)) { saveSet(); await draw(); } room(); halt(); const k = panelKind; ready(); panelKind = k; }
  } catch (err) { console.error(err); toast(err.message || 'Something went wrong. Try again.'); }
});
document.addEventListener('input', e => { if (e.target.id === 'cvol') { set.clickVol = +e.target.value; saveSet(); } if (e.target.id === 'trange') setBpm(+e.target.value); if (e.target.id === 'bpm') { const v = Math.round(+e.target.value); if (v >= bpmMin() && v <= bpmMax()) setTempo(v / written().bpm * 100, true); } if (e.target.id === 'inp') { set.input = e.target.value; saveSet(); } });
document.addEventListener('change', e => { if (e.target.id === 'cvol' && !Metro.src && !run && Player.on()) { Player.pings = {}; Player.ping('click', () => URL.createObjectURL(Player.wav(Player.click(true), 16000))); } else if (e.target.id === 'cvol' && !Metro.src && !run) { Sound.start(); Sound.alive().then(ok => { if (ok) Sound.tick(Sound.ctx.currentTime + .06, true); }); } if (e.target.id === 'bpm') { if (+e.target.value > 0) setBpm(+e.target.value); else tempoSync(); } });
document.addEventListener('keydown', e => { if (e.target.id === 'bpm' && e.key === 'Enter') { e.target.blur(); return; } if (e.key === 'Escape') closePanel(); else if (e.key === ' ' && S && $('#panel').hidden && !/BUTTON|INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); acts.go(); } });
async function take(files) { let last = null, ok = 0; for (const f of files) { try { const id = await addFile(f); ok++; if (id) last = id; } catch (e) { console.error(e); toast(e.message, 6000); } } if (last && ok === 1) await openScore(last); else if (ok) showLibrary(); }
$('#file').addEventListener('change', async e => { const f = [...e.target.files]; e.target.value = ''; await take(f); });
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length) take([...e.dataTransfer.files]); });
for (const x of ['pointerup', 'touchend', 'keydown']) addEventListener(x, () => { if (Sound.ctx && (Sound.stale || Sound.ctx.state !== 'running')) Sound.start(); }, true); // any tap can wake the sound
const K = $('#keys'); K.addEventListener('pointerdown', keyDown); for (const x of ['pointerup', 'pointercancel']) addEventListener(x, keyUp);
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(async () => { if (!S || !S.score) return; const busy = run && run.kind; if (busy === 'learn') { const L = run.L; await draw(); buildKeys(); cur = null; for (let i = 0; i < L.i; i++) L.steps[i].notes.forEach(n => tint(n, n.hand === 'L' ? '#A65E00' : '#2B5FB3')); showStep(); return; } if (busy === 'follow') { const r = run; r.busy = true; await draw(); r.busy = false; if (run === r && r.tr) { r.el = null; r.free = 0; followShow(r, true); } return; } if (busy) halt(); await draw(); buildKeys(); if (result) showMarks(result); else ready(); }, 250); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { Midi.refresh('auto'); if (Sound.used && !Sound.mic && !run && S) startOver(); } if (document.hidden) { Sound.stale = true; Metro.stop(); if (panelKind === 'tempo') tempoSync(); if (run && run.kind === 'follow') stopFollow(); else if (run && run.kind !== 'learn') { halt(); if (S) ready(); } } });

/* A short tune of our own, so the page can be tried before adding a score. */
function demoXml() {
  const R = 'E4q G4q A4q G4q|E4e F4e G4q E4h|D4q F4q G4q F4q|E4q D4e C4e D4h|E4q G4q A4q C5q|B4e A4e G4q E4h|F4q E4q D4q G4q|C4w'.split('|'), L = 'C3h E3h|C3h G3h|B2h G3h|C3h G2h|C3h F3h|G3h C3h|D3h G2h|C3w'.split('|'), D = {w:[8, 'whole'], h:[4, 'half'], q:[2, 'quarter'], e:[1, 'eighth']};
  const n = (s, v, st) => { const m = s.match(/([A-G])(\d)(\w)/); return `<note><pitch><step>${m[1]}</step><octave>${m[2]}</octave></pitch><duration>${D[m[3]][0]}</duration><voice>${v}</voice><type>${D[m[3]][1]}</type><staff>${st}</staff></note>`; };
  const dyn = {0:'mp', 4:'f', 6:'p'};
  return `<?xml version="1.0"?><score-partwise version="3.1"><work><work-title>Example: a short walk</work-title></work><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${R.map((r, i) => `<measure number="${i + 1}">${i ? '' : '<attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes><direction placement="above"><direction-type><words>Easy</words></direction-type><staff>1</staff><sound tempo="96"/></direction>'}${dyn[i] ? `<direction placement="below"><direction-type><dynamics><${dyn[i]}/></dynamics></direction-type><staff>1</staff></direction>` : ''}${r.split(' ').map(x => n(x, 1, 1)).join('')}<backup><duration>8</duration></backup>${L[i].split(' ').map(x => n(x, 5, 2)).join('')}</measure>`).join('')}</part></score-partwise>`;
}
window.__bbb = {get S() { return S; }, get run() { return run; }, Midi, Sound, Player, Metro, set, addXml, openScore, setRange, noteOn, drawn, Store, barBox};
$('#version').textContent = 'Version ' + VERSION;
setInterval(() => { if (!document.hidden && Midi.acc && Midi.state !== 'on') { const k = Midi.ports(Midi.acc).map(i => i.id + i.name + i.state).join(); if (k !== Midi.seen) { Midi.seen = k; Midi.scan(); } } }, 1500); // for browsers that add a piano without saying so
(async () => { await Store.open(); if (!navigator.requestMIDIAccess) Midi.state = 'unsupported'; await showLibrary(); ui(); Midi.connect(true); await comeBack(); })();
})();
