import fs from 'fs';
const r = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const osmdDir = process.env.OSMD || 'node_modules/opensheetmusicdisplay';
const osmd = fs.readFileSync(`${osmdDir}/build/opensheetmusicdisplay.min.js`, 'utf8').replace(/\/\/# sourceMappingURL.*$/m, '');
const lic = 'OpenSheetMusicDisplay (BSD-3-Clause)\n' + fs.readFileSync(`${osmdDir}/LICENSE`, 'utf8') + '\n' + r('licenses/vexflow.txt') + '\n' + r('licenses/jszip.txt');
const safe = s => s.replace(/<\/script/gi, '<\\/script');
let h = r('src/index.html'); const put = (k, v) => { h = h.split(k).join(v); };
put('/*CSS*/', r('src/style.css')); put('/*OSMD*/', '/*\n' + lic.replace(/\*\//g, '') + '*/\n' + safe(osmd)); put('/*ENGINE*/', safe(r('src/engine.js')) + '\n' + safe(r('src/follow.js')) + '\nwindow.__LICENSE=' + JSON.stringify(lic) + ';'); put('/*APP*/', safe(r('src/app.js')));
fs.mkdirSync(new URL('./', import.meta.url), {recursive:true}); fs.writeFileSync(new URL('index.html', import.meta.url), h); console.log('index.html', (h.length / 1e6).toFixed(2), 'MB');
