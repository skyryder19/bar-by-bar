// Written speed, steps of one, and the metronome's beats and accents.
import {open,load} from './sim.mjs';
let fails=0; const ok=(n,c,x='')=>{ if(!c) fails++; console.log(c?'ok  ':'FAIL',n,x); };
const num=pg=>pg.evaluate(()=>+document.querySelector('#tempo b').textContent);
const spy=pg=>pg.evaluate(()=>{ const s=window.__bbb.Sound,o=s.tick; window.__t=[]; s.tick=function(t,d){ window.__t.push([t,d?1:0]); return o.call(this,t,d); }; });
const got=pg=>pg.evaluate(()=>{ const t=window.__t; window.__t=[]; return {beat:t.map(x=>x[1]).join(''),gaps:t.slice(1).map((x,i)=>+(x[0]-t[i][0]).toFixed(3))}; });
const even=(g,want)=>g.length&&g.every(x=>Math.abs(x-want)<.004);
const J=[];
J.push((async()=>{ const {pg,close}=await open(); await load(pg,'Interstellar'); await spy(pg);
 const at=(a,b,s)=>pg.evaluate(([a,b,s])=>window.__bbb.setRange(a,b,s),[a,b,s]).then(()=>pg.waitForTimeout(150));
 await at(0,1,'listen'); await pg.click('#tempo'); await pg.click('[data-tempo="100"]'); ok('written speed, 3/4',(await num(pg))===100,await pg.textContent('#tv')); await pg.screenshot({path:'/tmp/m1.png'}); await pg.click('[data-act=close]');
 await pg.click('#controls [data-act=slower]'); ok('one slower',(await num(pg))===99); for(let i=0;i<4;i++) await pg.click('#controls [data-act=faster]'); ok('four faster',(await num(pg))===103);
 const b=await (await pg.$('#controls [data-act=slower]')).boundingBox(); await pg.mouse.move(b.x+15,b.y+20); await pg.mouse.down(); await pg.waitForTimeout(1200); await pg.mouse.up(); await pg.waitForTimeout(60); const h=await num(pg); ok('holding keeps going',h<100&&h>85,h); await pg.waitForTimeout(400); ok('and stops on release',(await num(pg))===h);
 await pg.click('#tempo'); await pg.fill('#bpm','100'); await pg.keyboard.press('Enter'); ok('typed speed',(await num(pg))===100); await pg.fill('#bpm','999'); await pg.keyboard.press('Enter'); ok('too fast is held at twice the written speed',(await num(pg))===200&&(await pg.inputValue('#bpm'))==='200'); await pg.fill('#bpm','100'); await pg.keyboard.press('Enter'); await pg.click('[data-act=close]');
 await pg.click('#go'); await pg.waitForTimeout(4600); let g=await got(pg); ok('listen in 3/4: high low low',g.beat==='100100'&&even(g.gaps,.6),JSON.stringify(g));
 await at(75,75,'listen'); ok('written speed, 12/8, is the same 100',(await num(pg))===100); await got(pg); await pg.click('#go'); await pg.waitForTimeout(4600); g=await got(pg); ok('listen in 12/8: high then three low',g.beat==='1000'&&even(g.gaps,.9),JSON.stringify(g));
 await pg.click('#tempo'); console.log('    ',await pg.textContent('#mt')); await pg.screenshot({path:'/tmp/m2.png'}); await pg.click('[data-act=close]');
 // on and off during a run
 await at(0,7,'listen'); await pg.click('#go'); await pg.waitForTimeout(1500); await pg.click('#t-click'); await pg.waitForTimeout(100); await got(pg); await pg.waitForTimeout(1500); ok('off during play',(await got(pg)).beat===''); await pg.click('#t-click'); await pg.waitForTimeout(1500); g=await got(pg); ok('on again during play',g.beat.length>=2,g.beat); await pg.click('#go');
 // learn: off until asked for, then runs by itself while it waits for you
 await at(0,3,'R'); await got(pg); await pg.click('#go'); await pg.waitForTimeout(900); ok('learn is quiet at first',(await got(pg)).beat===''); await pg.click('#t-click'); await pg.waitForTimeout(3300); g=await got(pg); ok('learn metronome runs while waiting',/^10010/.test(g.beat)&&even(g.gaps,.6),JSON.stringify(g)); await pg.screenshot({path:'/tmp/m3.png'});
 await pg.click('#controls [data-act=slower]'); await pg.waitForTimeout(700); await got(pg); await pg.waitForTimeout(1900); g=await got(pg); ok('follows a new speed without stopping',even(g.gaps,60/99)&&await pg.evaluate(()=>!!window.__bbb.run),JSON.stringify(g)); await pg.click('#go'); await pg.waitForTimeout(200); await got(pg); await pg.waitForTimeout(900); ok('stops with the exercise',(await got(pg)).beat==='');
 // alone
 await pg.click('#tempo'); await pg.fill('#bpm','120'); await pg.keyboard.press('Enter'); await pg.click('#p-try'); await pg.waitForTimeout(2500); g=await got(pg); ok('metronome alone',/^1001/.test(g.beat)&&even(g.gaps,.5),JSON.stringify(g)); await pg.click('[data-act=close]'); await pg.waitForTimeout(200); await got(pg); await pg.waitForTimeout(800); ok('closing the panel stops it',(await got(pg)).beat==='');
 // volume: plain numbers on each sound, nothing in the sound's way out changes
 const vol=async v=>{ await pg.evaluate(v=>{ const e=document.querySelector('#cvol'); e.value=v; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); },v); await pg.waitForTimeout(400); };
 const lv=()=>pg.evaluate(()=>[window.__bbb.Sound.tick(window.__bbb.Sound.ctx.currentTime,true).g.gain.value,window.__bbb.Sound.back()].map(x=>+x.toFixed(2)));
 await at(0,1,'listen'); await pg.click('#tempo'); ok('starts at 70',(await pg.inputValue('#cvol'))==='70'); const g0=await pg.evaluate(()=>{const s=window.__bbb.Sound;window.__n=[s.out,s.lim,s.end];return s.out.gain.value}); await got(pg); await vol(100); ok('letting go of the slider plays one click',(await got(pg)).beat==='1'); const m1=await lv(); await vol(20); const m2=await lv(); ok('louder and softer',m1[1]===.4&&m2[1]===1,JSON.stringify([m1,m2])); await vol(100); ok('same sound path throughout',await pg.evaluate(g=>{const s=window.__bbb.Sound;return s.out===window.__n[0]&&s.lim===window.__n[1]&&s.end===window.__n[2]&&s.out.gain.value===g},g0)); await pg.click('#p-click'); ok('piano back to full when off',(await lv())[1]===1); await pg.click('#p-click'); await pg.click('[data-act=close]');
 ok('volume is remembered',await pg.evaluate(()=>JSON.parse(localStorage.getItem('barbybar-settings')).clickVol)===100);
 ok('a damaged setting falls back',await pg.evaluate(()=>{const s=window.__bbb.set; const r=[]; for(const v of ['x',NaN,undefined,{}]) { s.clickVol=v; r.push(window.__bbb.Sound.vol()); } s.clickVol=70; return r.every(x=>x===.7)}));
 // in time, count-in stays with the metronome off
 await at(0,1,'T'); await pg.evaluate(()=>{ window.__bbb.set.tempoClick=false; }); await got(pg); await pg.click('#go'); await pg.waitForTimeout(3500); g=await got(pg); ok('count-in stays when off',g.beat==='100',g.beat); await pg.click('#go'); await close(); })());
J.push((async()=>{ const {pg,close}=await open(); await load(pg,'Chopin-Nocturne-C-sharp-minor'); await spy(pg); const at=(a,b)=>pg.evaluate(([a,b])=>window.__bbb.setRange(a,b,'listen'),[a,b]).then(()=>pg.waitForTimeout(150));
 await at(0,0); await pg.evaluate(()=>{window.__bbb.S.tempo=200;}); await at(0,0); ok('Chopin at twice 58',(await num(pg))===116); await pg.click('#go'); await pg.waitForTimeout(2800); let g=await got(pg); ok('4/4: high then three low',g.beat==='1000',JSON.stringify(g));
 await at(31,32); await got(pg); await pg.click('#go'); await pg.waitForTimeout(5200); g=await got(pg); ok('5/4 then 3/4',g.beat==='10000100',JSON.stringify(g)); await close(); })());
await Promise.all(J.map(p=>p.catch(e=>{ fails++; console.log('FAIL',e.message.slice(0,400)); }))); console.log(fails?fails+' failed':'all passed'); process.exit(fails?1:0);
