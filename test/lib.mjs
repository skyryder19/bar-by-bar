import chromium from '@sparticuz/chromium';
import { chromium as pw } from 'playwright';
export async function launch(extra=[]){ const p=await chromium.executablePath(); return pw.launch({executablePath:p,args:['--no-sandbox','--headless=shell','--use-angle=swiftshader','--use-gl=angle','--no-zygote','--autoplay-policy=no-user-gesture-required','--font-render-hinting=none',...extra],headless:true}); }
