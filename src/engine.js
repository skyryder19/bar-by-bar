/* Score model, step-by-step learner and grader. No page code in here. */
const Engine = (() => {
'use strict';
const STEP = {C:0,D:2,E:4,F:5,G:7,A:9,B:11};
const EPS = 0.02;
const DYN = {pppp:0.5,ppp:1,pp:2,p:3,mp:4,mf:5,f:6,ff:7,fff:8,ffff:8.5};
const LEVEL_NAMES = ['ppp','ppp','pp','p','mp','mf','f','ff','fff','fff'];
const levelName = l => LEVEL_NAMES[Math.max(0, Math.min(9, Math.round(l)))];
const velToLevel = v => (v - 1) / 16;           // pp 33, p 49, mf 80, f 96
const levelToVel = l => Math.max(12, Math.min(124, Math.round(l * 16 + 1)));
const clamp = (x,a,b) => Math.max(a, Math.min(b, x));
const median = a => { if (!a.length) return 0; const s=[...a].sort((x,y)=>x-y), h=s.length>>1; return s.length%2 ? s[h] : (s[h-1]+s[h])/2; };
const mean = a => a.length ? a.reduce((x,y)=>x+y,0)/a.length : 0;

/* ---------- opening files ---------- */
async function unzip(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let e = -1;
  for (let i = u8.length - 22; i >= 0 && i > u8.length - 66000; i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('This .mxl file looks damaged.');
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  const files = {};
  for (let i = 0; i < n; i++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
    files[name] = async () => {
      const ds = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
      const raw = u8.slice(ds, ds + csize);
      if (method === 0) return raw;
      if (method !== 8) throw new Error('This .mxl file uses a compression I can\'t open.');
      return new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    };
    p += 46 + nl + xl + cl;
  }
  return files;
}
function decodeText(u8) {
  if (u8[0] === 0xFF && u8[1] === 0xFE) return new TextDecoder('utf-16le').decode(u8);
  if (u8[0] === 0xFE && u8[1] === 0xFF) return new TextDecoder('utf-16be').decode(u8);
  return new TextDecoder().decode(u8);
}
async function readScoreFile(buf) {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0x50 && u8[1] === 0x4B) {
    const files = await unzip(buf); let root = null;
    if (files['META-INF/container.xml']) {
      const c = new DOMParser().parseFromString(decodeText(await files['META-INF/container.xml']()), 'application/xml');
      const r = c.querySelector('rootfile'); root = r && r.getAttribute('full-path');
    }
    if (!root || !files[root]) root = Object.keys(files).find(k => !k.startsWith('META-INF') && /\.(musicxml|xml)$/i.test(k));
    if (!root) throw new Error('There is no score inside this .mxl file.');
    return decodeText(await files[root]());
  }
  return decodeText(u8);
}

/* ---------- MusicXML to notes ---------- */
const kid = (el, tag) => { for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (c.tagName === tag) return c; return null; };
const kids = (el, tag) => { const o=[]; for (let c = el.firstElementChild; c; c = c.nextElementSibling) if (c.tagName === tag) o.push(c); return o; };
const txt = (el, tag) => { const k = kid(el, tag); return k ? k.textContent.trim() : null; };
const num = (el, tag, d) => { const t = txt(el, tag); const n = t === null ? NaN : parseFloat(t); return isNaN(n) ? d : n; };

function parseScore(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('This file isn\'t readable MusicXML.');
  const root = doc.documentElement;
  if (root.tagName === 'score-timewise') throw new Error('This is a timewise MusicXML file. Export it again as standard MusicXML.');
  if (root.tagName !== 'score-partwise') throw new Error('This isn\'t a MusicXML score.');
  const notices = [];
  let parts = kids(root, 'part');
  const stavesOf = p => { let n = 1; for (const s of p.getElementsByTagName('staves')) n = Math.max(n, parseInt(s.textContent) || 1); return n; };
  // Keep the piano: the part with two staves, or two single-staff parts read as right and left.
  if (parts.length > 1) {
    const grand = parts.filter(p => stavesOf(p) >= 2);
    let keep = grand.length ? [grand[grand.length - 1]] : parts.slice(0, 2);
    if (parts.length > keep.length) notices.push('Only the piano part is used.');
    const ids = new Set(keep.map(p => p.getAttribute('id')));
    for (const p of parts) if (!ids.has(p.getAttribute('id'))) p.remove();
    const pl = kid(root, 'part-list');
    if (pl) for (const c of [...pl.children]) if (c.tagName === 'part-group' || !ids.has(c.getAttribute('id'))) c.remove();
    parts = keep;
  }
  if (!parts.length) throw new Error('This score has no notes in it.');

  const measures = [], raw = [], tempos = [], dynMarks = [], wedges = [], pedals = [];
  const sect = [], slurMarks = []; let hasRepeats = false, staffBase = 0, title = null, composer = null;
  const w = root.querySelector('work > work-title'), mt = kid(root, 'movement-title');
  title = (w && w.textContent.trim()) || (mt && mt.textContent.trim()) || null;
  const cr = root.querySelector('identification > creator[type="composer"]'); composer = cr ? cr.textContent.trim() : null;
  if (!title) { const c = [...root.querySelectorAll('credit > credit-words')].sort((a,b) => (parseFloat(b.getAttribute('font-size'))||0) - (parseFloat(a.getAttribute('font-size'))||0))[0]; title = c ? c.textContent.trim() : null; }

  // First pass finds bar lengths, second pass places notes.
  parts.forEach((part, pi) => {
    let div = 1, beats = 4, beatType = 4, fifths = 0; const nst = stavesOf(part);
    const ms = kids(part, 'measure'); const local = [];
    ms.forEach((mEl, i) => {
      let pos = 0, maxPos = 0, lastStart = 0; const items = []; let graceRun = {};
      const implicit = mEl.getAttribute('implicit') === 'yes';
      for (let el = mEl.firstElementChild; el; el = el.nextElementSibling) {
        const tag = el.tagName;
        if (tag === 'attributes') {
          div = num(el, 'divisions', div);
          const t = kid(el, 'time'); if (t && kid(t,'beats')) { beats = String(txt(t, 'beats')).split('+').reduce((a, b) => a + parseFloat(b), 0) || 4; beatType = num(t, 'beat-type', 4); }
          const k = kid(el, 'key'); if (k) fifths = num(k, 'fifths', fifths);
        } else if (tag === 'backup') pos -= num(el, 'duration', 0) / div;
        else if (tag === 'forward') { pos += num(el, 'duration', 0) / div; maxPos = Math.max(maxPos, pos); }
        else if (tag === 'barline') { if (kid(el, 'repeat') || kid(el, 'ending')) hasRepeats = true; const st = txt(el, 'bar-style') || ''; if (kid(el, 'repeat') || /light-light|heavy/.test(st)) sect.push(i + (el.getAttribute('location') === 'left' || (!el.hasAttribute('location') && pos < EPS) ? 0 : 1)); }
        else if (tag === 'sound') { const t = parseFloat(el.getAttribute('tempo')); if (t > 0) items.push({k:'tempo', q:pos, bpm:t}); }
        else if (tag === 'direction') {
          const q = pos + num(el, 'offset', 0) / div;
          const staff = num(el, 'staff', 1) + staffBase; let sTempo = null, sDyn = null, mTempo = null, unit = null;
          for (const s of kids(el, 'sound')) {
            const t = parseFloat(s.getAttribute('tempo')); if (t > 0) sTempo = t;
            const d = parseFloat(s.getAttribute('dynamics')); if (d > 0) sDyn = d;
            for (const a of ['dacapo','dalsegno','tocoda']) if (s.hasAttribute(a)) hasRepeats = true;
          }
          let words = '';
          for (const dt of kids(el, 'direction-type')) for (const x of dt.children) {
            if (x.tagName === 'words') words += ' ' + x.textContent; else if (x.tagName === 'rehearsal' || x.tagName === 'segno' || x.tagName === 'coda') sect.push(i);
            else if (x.tagName === 'metronome') {
              const u = {whole:4,half:2,quarter:1,eighth:.5,'16th':.25}[txt(x, 'beat-unit')], pm = num(x, 'per-minute', NaN);
              if (u && pm > 0) { unit = u * (kid(x, 'beat-unit-dot') ? 1.5 : 1); mTempo = pm * unit; }
            } else if (x.tagName === 'dynamics') for (const d of x.children) {
              const n = d.tagName === 'other-dynamics' ? d.textContent.trim() : d.tagName;
              if (DYN[n] !== undefined) items.push({k:'dyn', q, level:DYN[n], staff});
              else if (n === 'fp') { items.push({k:'dyn', q, level:3, staff}); }
              sDyn = null;
            } else if (x.tagName === 'wedge') items.push({k:'wedge', q, type:x.getAttribute('type'), n:(x.getAttribute('number')||'1') + ':' + staff, staff});
            else if (x.tagName === 'pedal') items.push({k:'ped', q, type:x.getAttribute('type')});
          }
          if (sTempo || mTempo) items.push({k:'tempo', q, bpm:sTempo || mTempo, unit, marked:!!(mTempo || words.trim())});
          const lw = words.toLowerCase();
          if (sDyn) items.push({k:'dyn', q, level:velToLevel(sDyn * .9), staff, soft:true});
          if (/cresc/.test(lw) && !/decresc/.test(lw)) items.push({k:'ramp', q, dir:1, staff});
          else if (/\bdim|decresc|morendo|smorz|perdendosi/.test(lw)) items.push({k:'ramp', q, dir:-1, staff});
        } else if (tag === 'note') {
          if (kid(el, 'cue')) { if (!kid(el,'chord')) { pos += num(el,'duration',0)/div; maxPos = Math.max(maxPos,pos);} continue; }
          const grace = !!kid(el, 'grace'), chord = !!kid(el, 'chord'), rest = !!kid(el, 'rest');
          const dur = grace ? 0 : num(el, 'duration', 0) / div;
          const start = chord ? lastStart : pos;
          const voice = (txt(el, 'voice') || '1') + '/' + pi, staff = num(el, 'staff', 1) + staffBase;
          const p = kid(el, 'pitch');
          if (p && !rest) {
            const step = txt(p, 'step'), alter = num(p, 'alter', 0), oct = num(p, 'octave', 4);
            const nt = {k:'note', q:start, dur, midi:12 * (oct + 1) + STEP[step] + Math.round(alter), step, alter, oct, voice, staff, grace, tieIn:false, tieOut:false, fifths, tup:0};
            for (const t of kids(el, 'tie')) t.getAttribute('type') === 'stop' ? nt.tieIn = true : nt.tieOut = true;
            const tm = kid(el, 'time-modification'); if (tm) nt.tup = num(tm, 'actual-notes', 0);
            const no = kid(el, 'notations');
            if (no) {
              for (const t of kids(no, 'tied')) { const ty = t.getAttribute('type'); if (ty === 'stop') nt.tieIn = true; if (ty === 'start') nt.tieOut = true; }
              for (const t of kids(no, 'slur')) items.push({k:'slur', q:start, type:t.getAttribute('type'), n:(t.getAttribute('number') || '1') + '/' + pi});
              if (kid(no, 'arpeggiate')) nt.arp = true;
              if (kid(no, 'fermata')) nt.fermata = true;
              const ar = kid(no, 'articulations'); if (ar && (kid(ar, 'accent') || kid(ar, 'strong-accent'))) nt.accent = true;
              const or = kid(no, 'ornaments');
              if (or) {
                if (kid(or, 'trill-mark') || kid(or, 'wavy-line')) nt.trill = 'trill';
                else if (kid(or, 'mordent') || kid(or, 'inverted-mordent') || kid(or, 'turn') || kid(or, 'inverted-turn') || kid(or, 'delayed-turn')) nt.trill = 'turn';
                const tr = kid(or, 'tremolo'); if (tr) nt.trill = 'tremolo';
              }
            }
            if (grace) { (graceRun[voice] = graceRun[voice] || []).push(nt); nt.chordGrace = chord; }
            else if (graceRun[voice]) { graceRun[voice].forEach(g => g.graceTo = start); delete graceRun[voice]; }
            items.push(nt);
          } else if (rest && kid(el, 'notations') && kid(kid(el, 'notations'), 'fermata')) items.push({k:'fermRest', q:start, dur});
          if (!chord && !grace) { lastStart = pos; pos += dur; maxPos = Math.max(maxPos, pos); }
          else if (!chord) lastStart = pos;
        }
      }
      for (const v in graceRun) graceRun[v].forEach(g => g.graceTo = -1); // before the barline
      local.push({items, len:maxPos || beats * 4 / beatType, beats, beatType, implicit, label:mEl.getAttribute('number') || String(i + 1), fifths});
    });
    local.forEach((l, i) => {
      if (!measures[i]) measures[i] = {i, label:l.label, len:l.len, beats:l.beats, beatType:l.beatType, implicit:l.implicit, fifths:l.fifths};
      else measures[i].len = Math.max(measures[i].len, l.len);
      (measures[i].src = measures[i].src || []).push(l.items);
    });
    staffBase += nst;
  });
  const nStaves = staffBase;
  let s = 0; for (const m of measures) { m.start = s; s += m.len; const comp = m.beatType >= 8 && m.beats % 3 === 0 && m.beats >= 6; m.beatQ = comp ? 1.5 * 8 / m.beatType : 4 / m.beatType; }
  const totalQ = s;
  measures.forEach(m => { for (const items of m.src) for (const it of items) {
    const q = m.start + it.q;
    if (it.k === 'note') { it.m = m.i; it.rq = it.q; it.q = q;
      if (it.grace) it.mainQ = it.graceTo === -1 ? m.start + m.len : m.start + it.graceTo;
      raw.push(it); }
    else if (it.k === 'tempo') tempos.push({q, bpm:it.bpm, unit:it.unit || null, marked:!!it.marked});
    else if (it.k === 'dyn' || it.k === 'ramp') dynMarks.push({...it, q});
    else if (it.k === 'wedge') wedges.push({...it, q});
    else if (it.k === 'ped') pedals.push({q, type:it.type});
    else if (it.k === 'slur') slurMarks.push({q, type:it.type, n:it.n});
    else if (it.k === 'fermRest') (measures.fermRests = measures.fermRests || []).push(q + it.dur);
  } delete m.src; });

  /* Which hand: a voice belongs to the staff it mostly sits on. Where a voice crosses to the other
     staff, the hand follows it, unless the voice has nothing on its own staff in that bar. */
  const vs = {}; raw.forEach(n => { const v = vs[n.voice] = vs[n.voice] || {}; v[n.staff] = (v[n.staff] || 0) + 1; });
  const home = {}; for (const v in vs) { const e = Object.entries(vs[v]).sort((a, b) => b[1] - a[1]); const tot = e.reduce((x, y) => x + y[1], 0); home[v] = e[0][1] / tot >= .75 ? +e[0][0] : null; }
  const onHome = new Set(); raw.forEach(n => { if (n.staff === home[n.voice]) onHome.add(n.m + '|' + n.voice); });
  raw.forEach(n => { const st = home[n.voice] && onHome.has(n.m + '|' + n.voice) ? home[n.voice] : n.staff; n.hand = nStaves === 1 ? 'R' : (st === 1 ? 'R' : 'L'); });

  /* Ties: one key press, held for the whole length. */
  raw.sort((a, b) => a.q - b.q || (b.grace - a.grace) || a.midi - b.midi);
  const open = {}; const struck = [];
  for (const n of raw) {
    n.end = n.q + n.dur; n.refs = [{m:n.m, staff:n.staff, q:n.q, midi:n.midi, grace:n.grace}];
    if (n.tieIn && !n.grace) {
      const c = (open[n.midi] || []).filter(o => Math.abs(o.end - n.q) < EPS * 2);
      const o = c.find(o => o.voice === n.voice) || c[0];
      if (o) { o.end = n.end; o.refs.push(...n.refs); if (n.fermata) o.fermata = true; if (!n.tieOut) open[n.midi] = open[n.midi].filter(x => x !== o); continue; }
    }
    if (n.tieOut) (open[n.midi] = open[n.midi] || []).push(n);
    struck.push(n);
  }
  /* The same key written twice at one moment is one press. */
  const notes = [];
  for (const n of struck) {
    let dup = null;
    if (!n.grace) for (let i = notes.length - 1; i >= 0 && n.q - notes[i].q < EPS; i--) if (notes[i].midi === n.midi && !notes[i].grace) { dup = notes[i]; break; }
    if (dup) { if (dup.hand !== n.hand) dup.hand = 'B'; dup.refs.push(...n.refs); dup.end = Math.max(dup.end, n.end); dup.accent = dup.accent || n.accent; dup.trill = dup.trill || n.trill; if (n.tup < dup.tup) dup.tup = n.tup; }
    else notes.push(n);
  }
  notes.forEach((n, i) => { n.id = i; n.name = n.step + (n.alter > 0 ? (n.alter > 1 ? '𝄪' : '♯') : n.alter < 0 ? (n.alter < -1 ? '♭♭' : '♭') : '') + n.oct; n.free = n.tup >= 11; });

  { const c = {}; notes.forEach(n => { if (n.grace) { const k = n.m + '|' + n.midi + '|' + n.staff; n.refs[0].nth = c[k] = (c[k] === undefined ? 0 : c[k] + 1); } }); }
  /* Grace notes sit just before the note (or barline) they lead to. */
  const gr = {}; notes.filter(n => n.grace).forEach(n => { const k = n.voice + '|' + n.mainQ; (gr[k] = gr[k] || []).push(n); });
  for (const k in gr) { const g = gr[k]; g.forEach((n, i) => { n.graceBack = g.length - i; n.q = n.mainQ; }); }

  if (!tempos.length || tempos[0].q > EPS) tempos.unshift({q:0, bpm:tempos.length ? tempos[0].bpm : 100, unit:tempos.length ? tempos[0].unit : null});
  tempos.sort((a, b) => a.q - b.q);
  const slurs = []; { const o = {}; slurMarks.sort((a, b) => a.q - b.q || (a.type === 'stop' ? -1 : 1)); for (const x of slurMarks) { if (x.type === 'start') (o[x.n] = o[x.n] || []).push(x.q); else if (x.type === 'stop' && (o[x.n] || []).length) slurs.push({a:o[x.n].pop(), b:x.q}); } }
  tempos.forEach((t, i) => { if (!t.unit && i) t.unit = tempos[i-1].unit; }); // the note value the score counts its speed in
  let sec = 0; tempos.forEach((t, i) => { if (i) sec += (t.q - tempos[i-1].q) * 60 / tempos[i-1].bpm; t.sec = sec; });
  const tempoAt = q => { let r = tempos[0]; for (const t of tempos) { if (t.q <= q + 1e-6) r = t; else break; } return r; };
  const secAt = q => { const t = tempoAt(q); return t.sec + (q - t.q) * 60 / t.bpm; };

  /* Written loudness over time. */
  dynMarks.sort((a, b) => a.q - b.q);
  const segs = []; { // merge marks and hairpins into a list of {q, level} points with ramps
    const openW = {}, hair = [];
    wedges.sort((a, b) => a.q - b.q);
    for (const x of wedges) { if (x.type === 'stop') { const o = openW[x.n]; if (o) { hair.push({q:o.q, end:x.q, dir:o.type === 'crescendo' ? 1 : -1}); delete openW[x.n]; } } else if (x.type !== 'continue') openW[x.n] = x; }
    const ev = [...dynMarks.map(d => ({...d})), ...hair.map(h => ({k:'hair', ...h}))].sort((a, b) => a.q - b.q || (a.k === 'dyn' ? -1 : 1));
    let lvl = 4, base = 4; const abs = dynMarks.filter(d => d.k === 'dyn');
    for (const e of ev) {
      if (e.k === 'dyn') { lvl = base = e.level; segs.push({q:e.q, a:lvl, end:e.q, b:lvl}); }
      else {
        const next = abs.find(d => d.q > e.q + EPS); let end, tgt;
        if (e.k === 'hair') { end = Math.max(e.end, e.q + .25); tgt = next && next.q <= end + 1.05 ? next.level : clamp(lvl + e.dir, base - 1, base + 1); if (next && next.q < end) end = next.q; }
        else { end = Math.min(next ? next.q : e.q + 16, e.q + 32); tgt = next && Math.sign(next.level - lvl) === e.dir ? next.level : clamp(lvl + e.dir, base - 1.5, base + 1.5); }
        segs.push({q:e.q, a:lvl, end, b:tgt}); lvl = tgt;
      }
    }
    segs.hair = hair;
  }
  const levelAt = q => { let r = null; for (const s of segs) { if (s.q <= q + EPS) r = s; else break; } if (!r) return 4; if (q >= r.end || r.end - r.q < EPS) return r.b; return r.a + (r.b - r.a) * (q - r.q) / (r.end - r.q); };
  const markQs = segs.map(s => s.q);
  const marked = q => { let r = -1; for (const x of markQs) { if (x <= q + EPS) r = x; else break; } return r >= 0 && q - r <= 8 * measureAt(q).len + EPS; };
  const measureAt = q => { let lo = 0, hi = measures.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (measures[mid].start <= q + 1e-6) lo = mid; else hi = mid - 1; } return measures[lo]; };
  notes.forEach(n => { n.level = clamp(levelAt(n.q) + (n.accent ? .7 : 0), .5, 8.5); });

  pedals.sort((a, b) => a.q - b.q || (a.type === 'stop' ? -1 : 1));
  /* After a fermata or a free run the beat may restart where the player does. */
  const resets = [...(measures.fermRests || [])];
  notes.forEach((n, i) => { if (n.fermata) resets.push(n.end); if (n.free) { const nx = notes.slice(i + 1).find(x => x.hand === n.hand && !x.grace && x.q > n.q + 1e-6); if (nx && !nx.free) resets.push(nx.q); } });
  resets.sort((a, b) => a - b);

  if (hasRepeats) notices.push('Repeats are ignored. You play straight through the written bars.');
  const lens = notes.filter(n => n.trill).length;
  const nums = measures.map(m => parseInt(m.label)); const renum = nums.some((x, i) => isNaN(x) || (i && x !== nums[i-1] + 1) || x < 1);
  if (renum) parts.forEach(p => kids(p, 'measure').forEach((m, i) => { m.setAttribute('number', i + 1); m.removeAttribute('implicit'); }));
  const firstNo = renum ? 1 : nums[0];
  const engraveXml = new XMLSerializer().serializeToString(doc);
  return {title:title || 'Untitled', composer, measures, notes, slurs, sections:[...new Set(sect)], tempos, pedals, segs, resets, notices, totalQ, nStaves, trills:lens, firstNo, engraveXml,
    tempoAt, secAt, levelAt, marked, measureAt};
}

/* ---------- slices of the score ---------- */
const inHand = (n, h) => h === 'B' || n.hand === 'B' || n.hand === h;
function slice(score, from, to, hand) {
  const q0 = score.measures[from].start, last = score.measures[to], q1 = last.start + last.len;
  const speed0 = score.secAt(q0), out = [];
  for (const n of score.notes) {
    const m = n.m; if (m > to) { if (!n.grace) break; else continue; }
    if (!inHand(n, hand)) continue;
    if (m >= from && !(n.grace && n.mainQ >= q1 - EPS && false)) { const x = Object.create(n); x.t = score.secAt(n.q) - speed0; x.opt = n.grace; out.push(x); }
    else if (!n.grace && n.end > q0 + EPS) { const x = Object.create(n); x.q = q0; x.t = 0; x.opt = true; x.tiedIn = true; out.push(x); }
  }
  out.sort((a, b) => a.t - b.t || b.opt - a.opt || a.midi - b.midi);
  return {notes:out, q0, q1, dur:score.secAt(q1) - speed0, tAt:q => score.secAt(q) - speed0};
}
function stepsOf(sl) {
  const steps = [];
  for (const n of sl.notes) {
    if (n.opt) continue;
    const s = steps[steps.length - 1];
    if (s && n.q - s.q < EPS) s.notes.push(n); else steps.push({q:n.q, m:n.m, t:n.t, notes:[n]});
  }
  return steps;
}
const TRILL_NEAR = [-2, -1, 0, 1, 2];

/* ---------- learn: waits for the right keys ---------- */
class Learner {
  constructor(sl) {
    this.sl = sl; this.steps = stepsOf(sl); this.i = 0; this.need = null; this.pre = new Map();
    this.slips = 0; this.slipBars = {}; this.stepSlip = new Set(); this.trills = sl.notes.filter(n => n.trill); this.graces = sl.notes.filter(n => n.opt);
    this.load();
  }
  load() { const s = this.steps[this.i]; if (!s) { this.need = []; return; } this.need = s.notes.filter(n => !(this.pre.get(n.id))); }
  get done() { return this.i >= this.steps.length; }
  get step() { return this.steps[this.i]; }
  /* Returns {kind:'hit'|'ahead'|'ornament'|'wrong', note, advanced:[steps finished]} */
  press(midi) {
    if (this.done) return {kind:'ornament', advanced:[]};
    const s = this.step; let k = this.need.findIndex(n => n.midi === midi);
    if (k >= 0) {
      const note = this.need.splice(k, 1)[0]; const adv = [];
      while (!this.need.length && !this.done) { adv.push(this.step); this.i++; this.load(); if (this.done) break; }
      return {kind:'hit', note, advanced:adv};
    }
    for (let j = this.i + 1; j < this.steps.length; j++) {
      const f = this.steps[j]; if (f.q > s.q + .26 && j > this.i + 1) break;
      const n = f.notes.find(n => n.midi === midi && !this.pre.get(n.id));
      if (n) { this.pre.set(n.id, true); return {kind:'ahead', note:n, advanced:[]}; }
    }
    if (this.graces.some(g => g.midi === midi && (g.tiedIn ? this.i === 0 : g.q >= s.q - 4 && g.q <= s.q + 4))) return {kind:'ornament', advanced:[]};
    const pq = this.i ? this.steps[this.i - 1].q : s.q;
    if (this.trills.some(t => TRILL_NEAR.includes(midi - t.midi) && t.q <= s.q + EPS && t.end >= pq - EPS)) return {kind:'ornament', advanced:[]};
    this.slips++; this.slipBars[s.m] = (this.slipBars[s.m] || 0) + 1; this.stepSlip.add(this.i);
    return {kind:'wrong', midi, advanced:[]};
  }
  get accuracy() { return this.steps.length ? 1 - this.stepSlip.size / this.steps.length : 1; }
}

/* ---------- following a performance ----------
   For each key press, keep a score for every possible "how far behind the click is the player".
   Matching notes raise a guess, changing the guess costs a little. The best path through those
   guesses copes with drifting, hesitating, and stopping to repeat something. */
const DD = 0.02, HALF = 320, NW = 2 * HALF + 1, JUMP = 2.2, SIG = 0.075; // looks 6.4 s either side of the current guess
function lowerBound(a, x) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; }
class Follower {
  constructor(exp, keep) {
    this.by = {}; for (const n of exp) if (!n.opt) (this.by[n.midi] = this.by[n.midi] || []).push(n.t);
    this.base = -HALF; this.s = new Float32Array(NW); for (let d = 0; d < NW; d++) this.s[d] = -JUMP * DD * Math.abs(d - HALF); this.back = keep ? [] : null; this.best = 0;
  }
  press(t, midi) {
    const shift = this.best - HALF - this.base; // keep the window centred on the best guess (guesses are counted in steps of DD)
    if (Math.abs(shift) > HALF / 3) { const o = this.s, w = new Float32Array(NW).fill(-1e6); for (let d = 0; d < NW; d++) { const k = d + shift; if (k >= 0 && k < NW) w[d] = o[k]; } this.s = w; this.base += shift; }
    const s = this.s, c = JUMP * DD, B = this.base, back = this.back ? new Int32Array(NW) : null;
    if (back) for (let d = 0; d < NW; d++) back[d] = B + d;
    for (let d = 1; d < NW; d++) if (s[d-1] - c > s[d]) { s[d] = s[d-1] - c; if (back) back[d] = back[d-1]; }
    for (let d = NW - 2; d >= 0; d--) if (s[d+1] - c > s[d]) { s[d] = s[d+1] - c; if (back) back[d] = back[d+1]; }
    const a = this.by[midi]; let mx = -1e9, bi = 0;
    if (a) for (let d = 0; d < NW; d++) {
      const x = t - (B + d) * DD; let i = lowerBound(a, x); let g = 9;
      if (i < a.length) g = a[i] - x; if (i > 0) g = Math.min(g, x - a[i-1]);
      if (g < .3) s[d] += Math.exp(-g * g / (2 * SIG * SIG));
    }
    for (let d = 0; d < NW; d++) if (s[d] > mx) { mx = s[d]; bi = d; }
    if (mx > 500) for (let d = 0; d < NW; d++) s[d] -= mx;
    if (back) this.back.push({B, back});
    this.best = B + bi; return this.best * DD;
  }
  path() { const J = this.back.length, out = new Array(J); let g = this.best; for (let j = J - 1; j >= 0; j--) { out[j] = g * DD; const {B, back} = this.back[j]; g = back[Math.max(0, Math.min(NW - 1, g - B))]; } return out; }
}

/* ---------- grading ---------- */
const STRICT = {relaxed:1.5, normal:1, strict:.65};
function touchLevel(vel, touch) {
  if (!touch) return velToLevel(vel);
  const p = [[1, .5], [touch.soft, 3], [touch.mid, 4.7], [touch.loud, 6.3], [127, 8.5]];
  for (let i = 1; i < p.length; i++) if (vel <= p[i][0]) { const [a, b] = [p[i-1], p[i]]; return b[0] === a[0] ? b[1] : a[1] + (b[1] - a[1]) * (vel - a[0]) / (b[0] - a[0]); }
  return 8.5;
}
/* sl: slice. played: [{t, midi, vel}] with t in seconds from the first beat, latency removed.
   opts: {speed, strict, touch, until} ; until = seconds played, when stopped early. */
function grade(score, sl, played, opts = {}) {
  const speed = opts.speed || 1, K = STRICT[opts.strict || 'normal'];
  const until = opts.until === undefined ? Infinity : opts.until;
  const T = t => t / speed;
  let exp = sl.notes.map(n => ({n, t:T(n.t) - (n.grace ? Math.min(.09, .5 / speed) * n.graceBack : 0), midi:n.midi, opt:n.opt, q:n.q, m:n.m}));
  if (until < Infinity) exp = exp.filter(e => e.t < until - .05);
  exp.sort((a, b) => a.t - b.t);
  const P = played.map((p, i) => ({...p, i})).sort((a, b) => a.t - b.t);
  const fol = new Follower(exp, true); P.forEach(p => fol.press(p.t, p.midi));
  const path = P.length ? fol.path() : [];
  P.forEach((p, j) => { p.x = p.t - path[j]; });
  const beatAt = q => T(1) * 60 / score.tempoAt(q).bpm * score.measureAt(q).beatQ;

  /* Pair each key's presses with its written notes, in order, at the least total distance. */
  const pair = (tolF) => {
    const byE = {}, byP = {};
    exp.forEach(e => { e.p = null; (byE[e.midi] = byE[e.midi] || []).push(e); }); P.forEach(p => { p.e = null; (byP[p.midi] = byP[p.midi] || []).push(p); });
    for (const k in byP) { const A = byE[k], B = byP[k]; if (!A) continue;
      const na = A.length, nb = B.length, W = nb + 1, C = new Float32Array((na + 1) * W), G = new Uint8Array((na + 1) * W);
      for (let i = 0; i <= na; i++) for (let j = 0; j <= nb; j++) { if (!i && !j) continue; let best = 1e9, g = 0;
        if (i) { const c = C[(i-1)*W+j] + (A[i-1].opt ? .3 : 1); if (c < best) { best = c; g = 1; } }
        if (j) { const c = C[i*W+j-1] + 1; if (c < best) { best = c; g = 2; } }
        if (i && j) { const d = Math.abs(B[j-1].x - A[i-1].t), tol = tolF(A[i-1]); if (d < tol) { const c = C[(i-1)*W+j-1] + 1.2 * d / tol; if (c < best) { best = c; g = 3; } } }
        C[i*W+j] = best; G[i*W+j] = g; }
      for (let i = na, j = nb; i || j;) { const g = G[i*W+j]; if (g === 3) { A[i-1].p = B[j-1]; B[j-1].e = A[i-1]; i--; j--; } else if (g === 1) i--; else j--; }
    }
  };
  pair(e => e.opt ? .45 : clamp(.55 * beatAt(e.q), .2, .5) * (e.n.arp ? 1.4 : 1));
  const req = exp.filter(e => !e.opt), hits = req.filter(e => e.p);

  /* Extra keys: forgive trills and turns, then pair a wrong key with the note it stood in for. */
  const trills = exp.filter(e => e.n.trill).map(e => ({a:e.t - .15, b:T(sl.tAt(e.n.end)) + .25, midi:e.midi, only:e.n.trill === 'tremolo'}));
  const extras = [];
  for (const p of P) if (!p.e) { if (trills.some(r => p.x >= r.a && p.x <= r.b && (r.only ? p.midi === r.midi : Math.abs(p.midi - r.midi) <= 2))) p.orn = true; else if (hits.some(e => e.midi === p.midi && Math.abs(e.p.t - p.t) < .045)) p.orn = true; /* the same key reported twice */ else extras.push(p); }
  const missed = req.filter(e => !e.p);
  for (const e of missed) { let b = null, bd = 1e9; const tol = clamp(.4 * beatAt(e.q), .12, .35);
    for (const p of extras) if (!p.wrongFor) { const d = Math.abs(p.x - e.t), iv = Math.abs(p.midi - e.midi); if (d < tol && iv <= 12) { const c = d / tol + iv / 6; if (c < bd) { bd = c; b = p; } } }
    if (b) { b.wrongFor = e; e.wrong = b; } }
  const loose = extras.filter(p => !p.wrongFor);
  const notesScore = req.length ? 100 * hits.length / (req.length + loose.length * .75) : 0;

  /* Timing. dev = how late against the click, trend = where the player's own beat sits, jit = unevenness round it. */
  hits.forEach(e => { e.dev = e.p.t - e.t; });
  const H = hits.filter(e => !e.n.arp).sort((a, b) => a.t - b.t);
  const resets = score.resets.filter(q => q > sl.q0 && q < sl.q1).map(q => T(sl.tAt(q)) - .01);
  let base = 0, ri = 0;
  const segOf = t => { let k = 0; while (k < resets.length && resets[k] <= t) k++; return k; };
  H.forEach(e => e.seg = segOf(e.t));
  H.forEach((e, i) => { const w = Math.max(.6 * beatAt(e.q), .35), v = []; for (let j = i; j >= 0 && e.t - H[j].t <= w; j--) if (H[j].seg === e.seg) v.push(H[j].dev); for (let j = i + 1; j < H.length && H[j].t - e.t <= w; j++) if (H[j].seg === e.seg) v.push(H[j].dev); e.trend = median(v); });
  const segBase = {}; H.forEach(e => { if (e.seg && segBase[e.seg] === undefined && !e.n.free) segBase[e.seg] = e.trend; });
  H.forEach(e => { e.off = e.trend - (e.seg ? (segBase[e.seg] || 0) : 0); e.jit = e.dev - e.trend; });
  const timed = H.filter(e => !e.n.free);
  const f = (x, a, b) => clamp(1 - (Math.abs(x) - a) / (b - a), 0, 1);
  // Against the click itself: inside the band a note is in time, and the score falls to nothing at two and a half times that.
  timed.forEach(e => { e.band = clamp(.1 * beatAt(e.q), .035, .06) * K; e.cl = e.dev - (e.seg ? (segBase[e.seg] || 0) : 0); e.ts = f(e.cl, e.band, e.band * 2.5); e.inTime = Math.abs(e.cl) <= e.band; });
  // Notes struck together make one point on the graph.
  const onsets = []; timed.forEach(e => { const o = onsets[onsets.length-1]; if (o && Math.abs(o.t - e.t) < .012) o.es.push(e); else onsets.push({t:e.t, q:e.q, m:e.m, band:e.band, es:[e]}); });
  onsets.forEach(o => { o.late = median(o.es.map(e => e.cl)); o.ok = Math.abs(o.late) <= o.band; });
  const timingScore = timed.length >= 3 ? 100 * mean(timed.map(e => e.ts)) : null;

  /* Loudness, bar by bar, only where the score says something about it. */
  hits.forEach(e => { e.lv = touchLevel(e.p.vel, opts.touch); });

  /* Per bar */
  const bars = {}; for (let m = score.notes.length ? (sl.notes[0] ? score.measureAt(sl.q0).i : 0) : 0; m <= score.measureAt(sl.q1 - .001).i; m++) if (T(sl.tAt(score.measures[m].start)) < until - .05) bars[m] = {m, need:0, hit:0, missed:[], wrong:[], extra:[], ts:[], off:[]};
  req.forEach(e => { const b = bars[e.m]; if (!b) return; b.need++; if (e.p) b.hit++; else if (e.wrong) b.wrong.push(e); else b.missed.push(e); });
  loose.forEach(p => { const q = qAt(score, sl, p.x * speed); const b = bars[clamp(score.measureAt(q).i, 0, 1e9)]; p.q = q; if (b) { b.extra.push(p); p.m = b.m; } });
  timed.forEach(e => { const b = bars[e.m]; if (b) { b.ts.push(e.ts); b.off.push(e); } });
  const barList = Object.values(bars); const dynBars = [];
  for (const b of barList) {
    const M = score.measures[b.m];
    b.notes = b.need ? b.hit / (b.need + .75 * b.extra.length) : (b.extra.length ? 0 : 1);
    b.timing = b.ts.length ? mean(b.ts) : null;
    if (b.off.length >= 2) {
      b.late = median(b.off.map(e => e.off)); const s = b.off, dt = s[s.length-1].t - s[0].t;
      const drift = s[s.length-1].off - s[0].off; b.drift = dt > .3 * T(M.len * 60 / score.tempoAt(M.start).bpm) ? drift / dt : 0;
      const tolL = clamp(.12 * beatAt(M.start), .06, .11) * K; b.feel = b.late > tolL ? 'late' : b.late < -tolL ? 'early' : 'on';
      b.pace = b.drift > .05 && drift > .085 ? 'dragging' : b.drift < -.05 && drift < -.085 ? 'rushing' : 'steady';
    }
    const hb = hits.filter(e => e.m === b.m); if (hb.length) { b.level = mean(hb.map(e => e.lv)); b.want = mean(hb.map(e => e.n.level)); b.marked = score.marked(M.start + M.len / 2);
      if (b.marked && hb.length >= 2) { const d = b.level - b.want; b.dyn = clamp(1 - (Math.abs(d) - .9 * K) / 2.4, 0, 1); b.dynDir = d > .9 * K + .3 ? 'loud' : d < -.9 * K - .3 ? 'soft' : 'ok'; dynBars.push(b); } }
  }
  for (const b of barList) { const v = onsets.filter(o => o.m === b.m); if (!v.length) continue; const bad = v.filter(o => !o.ok), md = median(v.map(o => o.late)); // which bars the graph marks
    if (Math.abs(md) > v[0].band || bad.length > v.length * .34) { const e = bad.filter(o => o.late < 0).length; b.time = e >= bad.length * .75 ? 'early' : e <= bad.length * .25 ? 'late' : 'uneven'; } }
  const hair = []; for (const h of score.segs.hair) { if (h.q < sl.q0 - EPS || h.end > sl.q1 + EPS || h.end - h.q < .9) continue;
    const v = hits.filter(e => e.q >= h.q - EPS && e.q <= h.end + EPS); if (v.length < 4 || v[v.length-1].q - v[0].q < .5) continue;
    const mq = mean(v.map(e => e.q)), ml = mean(v.map(e => e.lv)); let sxy = 0, sxx = 0; v.forEach(e => { sxy += (e.q - mq) * (e.lv - ml); sxx += (e.q - mq) ** 2; });
    const ch = sxy / sxx * (h.end - h.q); hair.push({q:h.q, m:score.measureAt(h.q).i, dir:h.dir, change:ch, ok:ch * h.dir > .12}); }
  let dynScore = null; if (dynBars.length) { const a = mean(dynBars.map(b => b.dyn)); dynScore = 100 * (hair.length >= 1 ? .75 * a + .25 * hair.filter(h => h.ok).length / hair.length : a); }

  /* Overall pace, by a straight line through the player's beat. */
  let pace = 0, late = 0; if (timed.length >= 4) { late = median(timed.map(e => e.off)); const sg = {}; timed.forEach(e => (sg[e.seg] = sg[e.seg] || []).push(e)); let a = 0, b = 0; for (const k in sg) { const v = sg[k], mx = mean(v.map(e => e.t)), my = mean(v.map(e => e.off)); v.forEach(e => { a += (e.t - mx) * (e.off - my); b += (e.t - mx) ** 2; }); } pace = b > 0 ? a / b : 0; }
  const uneven = timed.length ? mean(timed.map(e => Math.abs(e.jit))) : 0;
  let wSum = 60, tot = 60 * notesScore; if (timingScore !== null) { wSum += 25; tot += 25 * timingScore; } if (dynScore !== null) { wSum += 15; tot += 15 * dynScore; }
  let total = tot / wSum; if (!P.length) total = 0; total = Math.min(total, notesScore + 12);
  return {total:Math.round(total), notes:Math.round(notesScore), timing:timingScore === null || !P.length ? null : Math.round(timingScore), dynamics:dynScore === null ? null : Math.round(dynScore),
    need:req.length, hit:hits.length, missed:missed.filter(e => !e.wrong), wrong:missed.filter(e => e.wrong), extra:loose, bars:barList, onsets, timed:timed.length, inTime:timed.filter(e => e.inTime).length, band:timed.length ? median(timed.map(e => e.band)) : 0, hair, pace, late, uneven, exp, played:P, ornaments:P.filter(p => p.orn).length + exp.filter(e => e.opt && e.p).length};
}
function qAt(score, sl, t) { const abs = t + score.secAt(sl.q0); let r = score.tempos[0]; for (const x of score.tempos) if (x.sec <= abs + 1e-9) r = x; return clamp(r.q + (abs - r.sec) * r.bpm / 60, sl.q0, sl.q1 - .001); }

/* ---------- what to hear ---------- */
function performance_(score, from, to, hand, speed) {
  const sl = slice(score, from, to, hand), ev = [];
  for (const n of sl.notes) {
    const vel = levelToVel(n.level), t = n.t / speed;
    if (n.tiedIn) { ev.push({t:0, end:sl.tAt(Math.min(n.end, sl.q1)) / speed, midi:n.midi, vel:Math.round(vel * .8), n}); continue; }
    if (n.grace) { const g = .085; ev.push({t:Math.max(0, t - g * n.graceBack), end:t - g * n.graceBack + g * 1.2, midi:n.midi, vel:Math.round(vel * .85), n}); continue; }
    const end = sl.tAt(Math.min(n.end, sl.q1)) / speed;
    if (n.trill === 'trill') {
      const scale = 'CDEFGAB', up = scale[(scale.indexOf(n.step) + 1) % 7], sharp = 'FCGDAEB', f = n.fifths;
      const alt = f > 0 && sharp.indexOf(up) < f ? 1 : f < 0 && sharp.indexOf(up) >= 7 + f ? -1 : 0;
      const hi = 12 * (n.oct + 1 + (up === 'C' ? 1 : 0)) + STEP[up] + alt; const tail = sl.notes.filter(x => x.grace && x.voice === n.voice && Math.abs(x.mainQ - n.end) < EPS).length * .085;
      let x = t, k = 0; const stop = end - tail; while (x < stop - .05) { const d = Math.min(.085, stop - x); ev.push({t:x, end:x + d * 1.05, midi:k % 2 ? hi : n.midi, vel:Math.round(vel * (k ? .8 : 1)), n:k ? null : n}); x += .085; k++; }
      continue;
    }
    ev.push({t, end:Math.max(t + .05, end - .01), midi:n.midi, vel, n});
  }
  /* The written pedal holds notes on. */
  const ped = []; let dn = null; for (const p of score.pedals) { if (p.type === 'start') dn = p.q; else if (p.type === 'stop' && dn !== null) { ped.push([dn, p.q]); dn = null; } else if (p.type === 'change') { if (dn !== null) ped.push([dn, p.q]); dn = p.q; } }
  const pt = ped.filter(p => p[1] > sl.q0 && p[0] < sl.q1).map(p => [sl.tAt(p[0]) / speed, sl.tAt(Math.min(p[1], sl.q1)) / speed]);
  for (const e of ev) { e.off = e.end; for (const [a, b] of pt) if (e.end > a - .02 && e.end < b) { e.off = b; break; } }
  ev.sort((a, b) => a.t - b.t); return {events:ev, pedal:pt, sl, dur:sl.dur / speed};
}
function clicks(score, from, to, speed) {
  const q0 = score.measures[from].start, out = [];
  for (let m = from; m <= to; m++) { const M = score.measures[m], short = M.implicit && M.len < M.beats * 4 / M.beatType - EPS; for (let b = 0, q = 0; q < M.len - EPS; q += M.beatQ, b++) out.push({t:(score.secAt(M.start + q) - score.secAt(q0)) / speed, down:b === 0 && !short, q:M.start + q}); }
  return out;
}
/* What the score writes at this bar: the speed, the note value it is counted in, and the metronome's beats. */
function written(score, m) { const M = score.measures[m], t = score.tempoAt(M.start), unit = t.unit || M.beatQ; return {bpm:t.bpm / unit, unit, beats:Math.max(1, Math.round(M.beats * 4 / M.beatType / M.beatQ)), beatQ:M.beatQ, beat:60 / t.bpm * M.beatQ, sig:M.beats + '/' + M.beatType}; }
function countIn(score, from, speed) {
  const M = score.measures[from], beats = Math.max(2, Math.round(M.beats * 4 / M.beatType / M.beatQ)), d = 60 / score.tempoAt(M.start).bpm * M.beatQ / speed;
  const n = beats <= 2 ? beats * 2 : beats; return {n, beat:d, len:n * d, per:beats};
}
/* Where the music breathes. Each barline gets a score from what is written around it: section lines, changes of key, metre
   or speed, slurs that end or run across, long notes and rests, music that comes back, and changes of texture. The split
   is then the one with the best total, with a pull towards four bars and towards an amount of notes that fits one sitting. */
function phraseScores(score) {
  const M = score.measures, N = M.length, B = new Array(N).fill(0), by = M.map(() => []); score.notes.forEach(n => { if (!n.grace) by[n.m].push(n); });
  const S = score.slurs, near = (a, b) => Math.abs(a - b) < .01;
  // the tune: the highest note at each moment, from the right hand where it plays
  const tune = by.map(ns => { const r = ns.some(n => n.hand !== 'L') ? ns.filter(n => n.hand !== 'L') : ns, o = new Map(); for (const n of r) { const c = o.get(n.q); if (!c || n.midi > c.midi) o.set(n.q, n); } return [...o.values()].sort((a, b) => a.q - b.q); });
  const sig = by.map((ns, i) => new Set(ns.map(n => Math.round((n.q - M[i].start) * 12) * 200 + n.midi))), same = (a, b) => { const x = sig[a], y = sig[b]; if (!x || !y || !x.size || !y.size) return 0; let k = 0; for (const v of x) if (y.has(v)) k++; return 2 * k / (x.size + y.size); };
  const beat = by.map((ns, i) => { const o = new Array(12).fill(0); ns.forEach(n => o[Math.min(11, Math.floor((n.q - M[i].start) / M[i].len * 12 + 1e-6))]++); return o; });
  const feel = by.map((ns, i) => { const L = ns.filter(n => n.hand === 'L'), Rr = ns.filter(n => n.hand !== 'L'), on = x => new Set(x.map(n => Math.round(n.q * 24))).size / M[i].len; return {l:on(L), r:on(Rr), hl:L.length ? mean(L.map(n => n.midi)) : null, hr:Rr.length ? mean(Rr.map(n => n.midi)) : null, v:ns.length ? mean(ns.map(n => n.level)) : null, beat:beat[i]}; });
  const avg = (a, b, k) => { const v = feel.slice(Math.max(0, a), Math.min(N, b)).map(f => f[k]).filter(x => x !== null); return v.length ? mean(v) : null; }, gap = (i, k, unit) => { const a = avg(i - 2, i, k), b = avg(i, i + 2, k); return a === null || b === null ? (a === b ? 0 : 1) : Math.min(1, Math.abs(a - b) / unit); };
  for (let i = 1; i < N; i++) {
    const q = M[i].start, a = M[i-1], b = M[i]; let v = 0;
    if (score.sections.includes(i)) v += 5; if (a.fifths !== b.fifths) v += 4; if (a.beats !== b.beats || a.beatType !== b.beatType) v += 3;
    if (score.tempos.some(t => t.marked && near(t.q, q))) v += 2.5;
    if (by[i-1].some(n => n.fermata && n.end > q - a.len / 2)) v += 3;
    if (S.length) { if (S.some(s => s.a < q - .01 && s.b > q + .01)) v -= 1.5; else if (S.some(s => s.b > q - a.len - .01 && s.b < q)) v += S.some(s => near(s.a, q)) ? 1.5 : .8; }
    const last = tune[i-1][tune[i-1].length - 1], first = tune[i][0]; // a rest or a long last note before the barline
    if (!tune[i-1].length || !tune[i].length) v += tune[i].length ? 2 : .5; else { const hold = (q - last.q) / a.len, usual = median(tune[i-1].concat(tune[i-2] || []).slice(-9).map((n, k, l) => k ? n.q - l[k-1].q : null).filter(x => x > 0)) || a.len; if (last.end > q + .01) v -= 1; else { v += Math.min(1.5, Math.max(0, hold - .2) * 2); if (q - last.end > a.len * .1) v += .8; if (q - last.q > usual * 1.9) v += .5; } }
    let back = 0; for (let j = 0; j < i - 1; j++) { const s1 = same(i, j), s2 = s1 > .7 ? same(i + 1, j + 1) : 0; if (s2 > .6) { const before = j ? same(i - 1, j - 1) : 0; back = Math.max(back, (s1 + s2) / 2 * (1 - before) * (i - j >= 4 ? 1 : .5)); } } v += 3 * back; // music heard before starts again here
    v += 1.3 * gap(i, 'l', 2) + 1.1 * gap(i, 'r', 2.5) + .8 * gap(i, 'hl', 10) + .8 * gap(i, 'hr', 10) + .7 * gap(i, 'v', 1.5);
    const cos = (x, y) => { const d = Math.sqrt(x.reduce((s, z) => s + z * z, 0) * y.reduce((s, z) => s + z * z, 0)); return d ? x.reduce((s, z, k) => s + z * y[k], 0) / d : 0; }; v += .8 * (1 - cos(beat[i-1], beat[i]));
    B[i] = v;
  }
  return B;
}
function smartPassages(score) {
  const M = score.measures, N = M.length, B = phraseScores(score), full = median(M.map(m => m.len)), work = M.map(m => new Set(score.notes.filter(n => n.m === m.i && !n.grace).map(n => Math.round(n.q * 24))).size), up = N > 1 && M[0].len < full * .8 ? 1 : 0;
  const run = M.map(m => score.notes.some(n => n.m === m.i && n.free)), shape = {1:5, 2:2.8, 3:1.6, 4:0, 5:1, 6:1.1, 7:2.2, 8:2.2}, best = new Array(N + 1).fill(Infinity), from = new Array(N + 1).fill(0); best[0] = 0;
  for (let e = 1; e <= N; e++) for (let a = Math.max(0, e - 9); a < e; a++) { const pick = a === 0 ? up : 0, len = e - a - pick; if (len > 8 || (len < 1 && N > 1)) continue; let w = 0, r = 0; for (let i = a; i < e; i++) { w += work[i]; if (run[i]) r++; }
    let c = shape[clamp(Math.round(len + r * 1.6), 1, 8)] + Math.max(0, r - 1) * 2; if (w > 72) c += (w - 72) / 20; if (w < 16 && len < 6) c += (16 - w) / 8; if (len > 5 && w > 48) c += (w - 48) / 16; // busy bars come in smaller helpings, sparse ones in larger
    const v = best[a] + c - (a ? B[a] : 0) + 1.6; if (v < best[e] - 1e-9) { best[e] = v; from[e] = a; } }
  const out = []; for (let e = N; e > 0; e = from[e]) out.unshift([from[e], e - 1]); return out;
}
/* How hard each bar is to play at the written speed, from what a hand has to do: how fast the notes come, how far it jumps,
   how wide and thick its chords are, whether it holds one line while playing another, and how the two hands fit together. */
const levelOf = v => v < 2.3 ? 1 : v < 5.7 ? 2 : 3;
const rangeLevel = (d, a, b) => { const v = d.slice(a, b + 1).map(x => x.v).sort((x, y) => y - x); return levelOf(mean(v.slice(0, Math.ceil(v.length / 2)))); }; // a passage is as hard as its harder half
function difficulty(score) {
  return score.measures.map(M => {
    const all = score.notes.filter(n => n.m === M.i), sec = Math.max(.2, score.secAt(M.start + M.len) - score.secAt(M.start)); if (!all.length) return {v:0, level:0};
    const hand = h => {
      const ns = all.filter(n => n.hand === h || n.hand === 'B'), on = new Map(); for (const n of ns) if (!n.grace) { const k = Math.round(n.q * 48); if (!on.has(k)) on.set(k, []); on.get(k).push(n); } const st = [...on.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => ({q:k / 48, t:score.secAt(k / 48), v, lo:Math.min(...v.map(n => n.midi)), hi:Math.max(...v.map(n => n.midi))})); if (!st.length) return {v:0, st};
      let peak = 0; for (let i = 0; i < st.length; i++) { let k = i; while (k + 1 < st.length && st[k+1].t - st[i].t < 1) k++; if (k > i) peak = Math.max(peak, Math.min(st.length / sec * 1.6, (k - i) / Math.max(.45, st[k].t - st[i].t))); } const rate = (peak + st.length / sec) / 2;
      let jump = 0, black = 0; for (let i = 1; i < st.length; i++) { const d = Math.max(0, Math.max(Math.abs(st[i].hi - st[i-1].hi), Math.abs(st[i].lo - st[i-1].lo)) - 7), dt = Math.max(.08, st[i].t - st[i-1].t); jump += Math.min(2.5, d / 12 / Math.sqrt(dt)); } jump /= Math.max(3, st.length);
      const wide = mean(st.map(s => Math.max(0, s.hi - s.lo - 9) / 4 + Math.max(0, s.v.length - 2) * .5)), held = st.filter(s => ns.some(n => !n.grace && n.q < s.q - .02 && n.end > s.q + .02)).length / st.length;
      return {st, v:.62 * Math.pow(rate, .95) + 2 * jump + 1.1 * wide + .7 * held * Math.min(1, rate / 3) + (ns.some(n => n.trill) ? 1.2 : 0) + Math.min(1, ns.filter(n => n.grace).length * .25) + (ns.some(n => n.free) ? 1.5 : 0)};
    };
    const R = hand('R'), L = hand('L'), key = q => Math.round(q * 48), r = new Set(R.st.map(s => key(s.q))), l = new Set(L.st.map(s => key(s.q))), a = Math.max(R.v, L.v), b = Math.min(R.v, L.v); let cross = 0;
    if (r.size && l.size) { const alone = [...r].filter(k => !l.has(k)).length, other = [...l].filter(k => !r.has(k)).length; cross = Math.min(alone / r.size, other / l.size); } // each hand moving while the other waits, as in two against three
    const acc = all.filter(n => n.alter !== 0).length / all.length, v = a + .55 * b + 1.4 * cross + .5 * acc; return {v, level:levelOf(v)};
  });
}
function autoPassages(score, size) { const out = [], N = score.measures.length; for (let i = 0; i < N; i += size) out.push([i, Math.min(N - 1, i + size - 1)]); if (out.length > 1 && out[out.length-1][1] - out[out.length-1][0] + 1 < size / 2) { const l = out.pop(); out[out.length-1][1] = l[1]; } return out; }
return {parseScore, readScoreFile, slice, stepsOf, Learner, Follower, grade, performance:performance_, clicks, countIn, written, autoPassages, smartPassages, phraseScores, difficulty, rangeLevel, levelName, levelToVel, velToLevel, median, mean, clamp, inHand};
})();
if (typeof module !== 'undefined') module.exports = Engine;
