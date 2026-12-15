// Only provide an offline message when opening the workspace. Browser-managed
// storage, Drive, reports, auth and licensed downloads bypass this handler.
const root = new URL(self.registration.scope);
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET' ||
      url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return;
  if(fieldScope&&url.pathname===root.pathname&&isFieldNavigation(url))return;
  const page = url.pathname.slice(root.pathname.length);
  if (!/^(?:versions\/v1\.0\.\d+\/)?(?:index\.html)?$/.test(page)) return;
  event.respondWith(fetch(event.request).catch(() => new Response(
    '<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ProElite Inspection</title><main style="max-width:32rem;margin:12vh auto;padding:1rem;font:1rem/1.6 system-ui"><h1>ProElite Inspection</h1><p>เชื่อมต่ออินเทอร์เน็ตเพื่อยืนยันบัญชีและเปิดแฟ้มงาน</p><p lang="en">Connect to the internet to verify your account and open your workspace.</p><a href="">ลองอีกครั้ง / Retry</a></main></html>',
    {status: 503, headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}}
  )));
});

// Explicit admin preview offline app shell. This caches static files from the exact preview,
// never authenticated responses, Drive files, inspection data or AI traffic.
const fieldScope=/\/preview\/[0-9a-f]{40}\/$/.test(root.pathname);
const fieldCache='proelite-field:'+root.pathname;
const isFieldNavigation=url=>url.searchParams.get('fieldqa')==='1'||url.searchParams.get('fieldpilot')==='1';
const fieldFiles=()=>[root.href,...(self.PROELITE_FIELD_SHELL||[]).map(p=>new URL(p,root).href)];
self.addEventListener('message',event=>{
 if(!fieldScope||event.data!=='PREPARE_INSPECTION_SHELL'||!event.ports?.[0])return;
 const reply=event.ports[0];
 event.waitUntil((async()=>{
  try{
   const urls=fieldFiles();
   if(urls.length<2)throw new Error('Static manifest unavailable');
   const cache=await caches.open(fieldCache);
   for(let i=0;i<urls.length;i+=4){
    const batch=urls.slice(i,i+4);
    const missing=(await Promise.all(batch.map(async url=>await cache.match(url)?null:url))).filter(Boolean);
    if(missing.length)await cache.addAll(missing.map(url=>new Request(url,{cache:'reload',credentials:'omit'})));
   }
   reply.postMessage(true);
  }catch{reply.postMessage(false);}
 })());
});
self.addEventListener('fetch',event=>{
 if(!fieldScope||event.request.method!=='GET')return;
 const url=new URL(event.request.url);
 if(url.origin!==root.origin||!url.pathname.startsWith(root.pathname))return;
 const isShell=event.request.mode==='navigate'&&url.pathname===root.pathname&&isFieldNavigation(url);
 const staticAsset=fieldFiles().slice(1).includes(url.href);
 if(!isShell&&!staticAsset)return;
 event.respondWith((async()=>{
  try{return await fetch(event.request);}
  catch{
   const cached=await caches.match(isShell?root.href:url.href,{cacheName:fieldCache});
   return cached??new Response('Offline. Open the preview online and prepare a project first.',{status:503});
  }
 })());
});

self.PROELITE_FIELD_SHELL=["assets/docx-preview-BAQX2j1z.js","assets/es-CD1xOCkG.js","assets/flashraw-C8GYiUt3.wasm","assets/flashraw_bindgen_gpu-D9KAHDlY.js","assets/flashraw_bindgen_jxl-CBymPLCc.js","assets/flashraw_bindgen_threads-EdWTt3lT.js","assets/flashraw_bindgen_threads_jxl-Bc4crtg9.js","assets/flashraw_simd-Cqf5Vs2d.wasm","assets/flashraw_simd_gpu-B-p8BQW7.wasm","assets/flashraw_simd_jxl-77VViXUN.wasm","assets/flashraw_simd_threads-C8Xz5H4x.wasm","assets/flashraw_simd_threads_jxl-DVSv04mw.wasm","assets/fontkit.es-DR7mae7-.js","assets/index-C-qQBdDD.js","assets/index-dYQ3y2pc.css","assets/index.es-MLqGMA06.js","assets/pako-Fd23p70w.js","assets/pdf-DFbfpema.js","assets/pdf.worker.min-BpjT7ScC.js","assets/pdf.worker.min-Cr_QfRGn.mjs","assets/purify.es-BE41VYJF.js","assets/recoveryDiskWriter.worker-CS3dnswL.js","assets/thread-worker.browser-BbFoNDWM.js","assets/worker-entry.browser-CdvgySM4.js","assets/worker.browser-DQzUmKgv.js","assets/xlsx-DFCGu4-A.js"];
