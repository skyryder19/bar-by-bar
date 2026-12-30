import {launch} from './lib.mjs'; import http from 'http'; import fs from 'fs';
export const PM=process.env.SCORES||'scores/';
export async function open(opts={}){ const srv=http.createServer((q,r)=>{r.setHeader('content-type','text/html');r.end(fs.readFileSync('index.html'))}).listen(0); const port=srv.address().port;
 const {args=[],...ctxo}=opts; const b=await launch(args); const ctx=await b.newContext({viewport:{width:393,height:760},deviceScaleFactor:2,hasTouch:true,isMobile:true,...ctxo}); const pg=await ctx.newPage();
 pg.on('console',m=>{ if(!/^\s*$/.test(m.text())) console.log('C',m.text())}); pg.on('pageerror',e=>console.log('E',e.message,e.stack?.slice(0,400)));
 await pg.addInitScript(()=>{ const inp={id:'a',name:'Test Piano',state:'connected',type:'input',onmidimessage:null}; const outp={id:'o',name:'Test Piano',state:'connected',type:'output',sent:[],send(d,t){this.sent.push([[...d],t])}}; window.__in=inp; window.__out=outp;
  const acc={inputs:new Map([['a',inp]]),outputs:new Map([['o',outp]]),onstatechange:null}; window.__acc=acc; Object.defineProperty(navigator,'requestMIDIAccess',{value:async()=>acc,configurable:true});
  window.__press=(m,v=60,ts)=>{ inp.onmidimessage&&inp.onmidimessage({data:new Uint8Array([0x90,m,v]),timeStamp:ts??performance.now()}); setTimeout(()=>inp.onmidimessage&&inp.onmidimessage({data:new Uint8Array([0x80,m,0]),timeStamp:performance.now()}),60); }; });
 await pg.goto(`http://localhost:${port}/`); await pg.waitForTimeout(400);
 return {pg,ctx,b,close:async()=>{await b.close();srv.close();}}; }
export const load=async(pg,f)=>{ await pg.setInputFiles('#file',PM+f+'.xml'); await pg.waitForFunction(()=>window.__bbb.S&&window.__bbb.S.chunks&&window.__bbb.S.chunks.length&&/Bars? /.test(document.querySelector('#where b').textContent)&&!document.querySelector('#go').textContent.match(/^$/),null,{timeout:60000}); await pg.waitForTimeout(500); };
