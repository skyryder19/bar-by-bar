// Feeds each score's own MIDI file, and deliberately flawed copies, through the grader.
import {launch} from './lib.mjs'; import fs from 'fs';
const b=await launch(); const pg=await b.newPage(); pg.on('console',m=>console.log(m.text())); pg.on('pageerror',e=>console.log('E',e.message));
await pg.addScriptTag({path:'src/engine.js'});
for(const [f,j] of [['Interstellar','int'],['Chopin-Nocturne-C-sharp-minor','cho']]){
 const xml=fs.readFileSync(`${process.env.SCORES||'scores/'}${f}.xml`,'utf8'), mid=JSON.parse(fs.readFileSync(`test/${j}.json`));
 await pg.evaluate(([xml,mid,f])=>{ const s=Engine.parseScore(xml), N=s.measures.length; let seed=7; const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647}, gauss=()=>Math.sqrt(-2*Math.log(rnd()+1e-9))*Math.cos(6.283*rnd());
  const base=(a,z,hand='B',sp=1)=>{ const q0=s.measures[a].start,q1=s.measures[z].start+s.measures[z].len,t0=s.secAt(q0); let P=mid.notes.filter(n=>n.q>=q0-.001&&n.q<q1-.001).map(n=>({t:(n.t-t0)/sp,midi:n.midi,vel:Engine.levelToVel(s.levelAt(n.q)),q:n.q})); if(hand!='B'){ P=P.filter(p=>s.notes.some(n=>n.midi==p.midi&&(Math.abs(n.q-p.q)<.01||n.grace)&&Engine.inHand(n,hand)));} return P; };
  const go=(name,a,z,P,o={},hand='B')=>{ const sl=Engine.slice(s,a,z,hand); const t0=performance.now(); const g=Engine.grade(s,sl,P,{speed:1,...o}); const ms=performance.now()-t0; console.log(`${f.slice(0,5)} ${name.padEnd(34)} total ${String(g.total).padStart(3)} notes ${String(g.notes).padStart(3)} timing ${String(g.timing).padStart(4)} dyn ${String(g.dynamics).padStart(4)} | need ${g.need} miss ${g.missed.length} wrong ${g.wrong.length} extra ${g.extra.length} orn ${g.ornaments} pace ${(g.pace*100).toFixed(1)}% late ${(g.late*1000).toFixed(0)}ms uneven ${(g.uneven*1000).toFixed(0)}ms rush ${g.bars.filter(b=>b.pace=='rushing').length} drag ${g.bars.filter(b=>b.pace=='dragging').length} behind ${g.bars.filter(b=>b.feel=='late').length} ahead ${g.bars.filter(b=>b.feel=='early').length} loud ${g.bars.filter(b=>b.dynDir=='loud').length} soft ${g.bars.filter(b=>b.dynDir=='soft').length} (${ms.toFixed(0)}ms)`); return g; };
  const A=0,Z=N-1; const all=()=>base(A,Z);
  go('exact',A,Z,all());
  go('human jitter 18ms',A,Z,all().map(p=>({...p,t:p.t+gauss()*.018,vel:p.vel+gauss()*4})));
  go('sloppy jitter 60ms',A,Z,all().map(p=>({...p,t:p.t+gauss()*.06})));
  let k=0; const miss=all().filter((p,i)=>i%20!=7); go(`every 20th note left out (${all().length-miss.length})`,A,Z,miss);
  go(`every 20th a semitone up (${all().filter((p,i)=>i%20==7).length})`,A,Z,all().map((p,i)=>i%20==7?{...p,midi:p.midi+1}:p));
  go('150 ms late throughout',A,Z,all().map(p=>({...p,t:p.t+.15})));
  go('600 ms late throughout',A,Z,all().map(p=>({...p,t:p.t+.6})));
  go('8% too fast',A,Z,all().map(p=>({...p,t:p.t/1.08})));
  go('10% too slow',A,Z,all().map(p=>({...p,t:p.t*1.1})));
  go('soft: loudness -25',A,Z,all().map(p=>({...p,vel:Math.max(5,p.vel-25)})));
  go('loud: loudness +40',A,Z,all().map(p=>({...p,vel:Math.min(127,p.vel+40)})));
  go('MIDI file as is, all at 72',A,Z,all().map(p=>({...p,vel:72}))); go('flat: all at 60',A,Z,all().map(p=>({...p,vel:60})));
  { const a=all(), i=a.findIndex(p=>p.t>60), t=a[i].t, back=a.filter(p=>p.t>t-2&&p.t<t); go('stops at 1:00, repeats 2 s, goes on',A,Z,[...a.filter(p=>p.t<t),...back.map(p=>({...p,t:p.t+2.6})),...a.filter(p=>p.t>=t).map(p=>({...p,t:p.t+2.6}))]); }
  go('one hand only (R of both)',A,Z,base(A,Z,'R')); go('right hand graded alone',A,Z,base(A,Z,'R'),{},'R'); go('left hand graded alone',A,Z,base(A,Z,'L'),{},'L');
  go('random keys',A,Z,all().map(p=>({...p,midi:30+Math.floor(rnd()*70)}))); go('silence',A,Z,[]);
  { const a=all(); go('rushes bars 21-24 by 12%, recovers',A,Z,a.map(p=>{const x=s.secAt(s.measures[20].start),y=s.secAt(s.measures[24].start); return p.t<x||p.t>=y?p:{...p,t:x+(p.t-x)/1.12}})); } go('70% speed',A,Z,base(A,Z,'B',.7),{speed:.7}); go('stopped halfway',A,Z,all().filter(p=>p.t<s.secAt(s.totalQ)/2),{until:s.secAt(s.totalQ)/2});
  // every four-bar passage alone, played like a person
  let lo=100,tl=100,bad=[]; for(let a=0;a<N;a+=4){ const z=Math.min(N-1,a+3); const P=base(a,z).map(p=>({...p,t:p.t+gauss()*.018+.03,vel:p.vel+gauss()*4})); const g=Engine.grade(s,Engine.slice(s,a,z,'B'),P,{speed:1}); if(g.notes<100||g.timing<88) bad.push([a+1,g.notes,g.timing,g.missed.length,g.extra.length]); lo=Math.min(lo,g.notes); tl=Math.min(tl,g.timing); } console.log('  passages of 4, human: lowest notes',lo,'lowest timing',tl,JSON.stringify(bad));
 },[xml,mid,f]);}
await b.close();
