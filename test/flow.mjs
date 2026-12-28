import {open,load} from './sim.mjs';
const {pg,close}=await open(); await load(pg,'Chopin-Nocturne-C-sharp-minor');
// every written note must find its drawn notehead, in every passage of the piece
console.log('say', await pg.textContent('#say'), '| go', await pg.textContent('#go'), '| midi', await pg.textContent('.top .midi'));
await pg.evaluate(()=>window.__bbb.setRange(4,7)); await pg.waitForTimeout(500);
const st=async t=>console.log(t,'| say:',(await pg.textContent('#say')).trim(),'| go:',await pg.textContent('#go'),'| path:',await pg.$$eval('#path button',b=>b.map(x=>x.textContent+(x.classList.contains('done')?'+':'')+(x.classList.contains('cur-stage')?'*':'')).join(' ')));
await st('open'); await pg.click('#go'); await pg.waitForTimeout(4000); await pg.screenshot({path:'/tmp/f1.png'}); await pg.waitForFunction(()=>!window.__bbb.run,null,{timeout:60000}); await st('after listen');
for(const h of ['R','L','B']){ await pg.click('#go'); await pg.waitForTimeout(200); await st('stage '+h); await pg.click('#go'); await pg.waitForTimeout(150);
 const n=await pg.evaluate(async h=>{ let k=0,bad=0; while(window.__bbb.run){ const L=window.__bbb.run.L; if(k%17==9&&h!=='R'){ window.__press(100+(k%3)); bad++; } for(const m of L.need.map(n=>n.midi)) window.__press(m,60); k++; await new Promise(r=>setTimeout(r,20)); if(k>400) return 'stuck '+k; } return [k,bad]; },h); await st('played '+h+' '+JSON.stringify(n)); if(h==='R') await pg.screenshot({path:'/tmp/f2.png'}); }
await pg.click('#go'); await pg.waitForTimeout(200); await st('stage T'); 
for(const mode of ['good','bad']){ await pg.click(mode==='good'?'#go':'[data-act=again]'); await pg.waitForFunction(()=>window.__bbb.run&&window.__bbb.run.p0);
 if(mode==='good'){ await pg.waitForTimeout(500); await pg.screenshot({path:'/tmp/f3.png'}); }
 await pg.evaluate(mode=>{ const r=window.__bbb.run; let i=0; for(const n of r.sl.notes){ if(n.opt) continue; i++; let m=n.midi,v=Math.round(n.level*16+1),t=n.t/r.speed; if(mode==='bad'){ if(i%11===5) continue; if(i%13===7) m+=1; t*=1.06; v+=35; } const at=r.p0+t*1000; setTimeout(()=>window.__press(m,v,at),Math.max(0,at-performance.now())); } },mode);
 await pg.waitForFunction(()=>!window.__bbb.run,null,{timeout:60000}); await pg.waitForTimeout(400); await st('graded '+mode); console.log(await pg.evaluate(()=>{const g=window.__lastResult;return JSON.stringify({total:g.total,notes:g.notes,timing:g.timing,dyn:g.dynamics,missed:g.missed.length,wrong:g.wrong.length,extra:g.extra.length,pace:g.pace,late:g.late})})); console.log(await pg.$$eval('.advice li',l=>l.map(x=>' - '+x.textContent).join('\n'))); await pg.screenshot({path:`/tmp/f4_${mode}.png`}); }
await pg.click('[data-act=close]'); await pg.waitForTimeout(200); await pg.screenshot({path:'/tmp/f5.png'}); await pg.click('[data-act=map]'); await pg.waitForTimeout(200); await pg.screenshot({path:'/tmp/f6.png'});
await close();
