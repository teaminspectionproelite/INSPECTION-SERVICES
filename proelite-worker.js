// Cache only the immutable, public shell of a prepared workspace.
// Account checks, Drive, project data and reports never pass through this cache.
const scope=new URL(self.registration.scope);
const bundlePath=/^\/INSPECTION-SERVICES\/(?:versions\/v1\.0\.\d+|preview\/[0-9a-f]{40})\/$/;
const releasePath=/^\/INSPECTION-SERVICES\/versions\/v1\.0\.\d+\/$/;
const launcherPath='/INSPECTION-SERVICES/';
const shellCache=base=>'proelite-field:'+base.pathname;
const launcherCache='proelite-offline-launcher-v1';
const marker=new URL(launcherPath+'offline-release-marker',scope.origin).href;
const isLauncher=scope.pathname===launcherPath;
const isBundle=bundlePath.test(scope.pathname);
const assets=()=>Array.isArray(self.PROELITE_FIELD_SHELL)?self.PROELITE_FIELD_SHELL.filter(p=>/^assets\/[\w.-]+\.(?:js|mjs|css|wasm|woff2?)$/.test(p)):[];
const offlineMessage=()=>new Response(
 '<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ProElite Inspection</title><main style="max-width:32rem;margin:12vh auto;padding:1rem;font:1rem/1.6 system-ui"><h1>ProElite Inspection</h1><p>เปิดแอปขณะมีอินเทอร์เน็ต แล้วเลือกแฟ้มและรอให้ขึ้น “พร้อมตรวจออฟไลน์” ก่อนตัดเน็ต</p><p lang="en">Open the app online and prepare a project for offline inspection first.</p><a href="">ลองอีกครั้ง / Retry</a></main></html>',
 {status:503,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}}
);
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('message',event=>{
 if(!isBundle||event.data!=='PREPARE_INSPECTION_SHELL'||!event.ports?.[0])return;
 const reply=event.ports[0];
 event.waitUntil((async()=>{
  try{
   if(!event.source?.url||new URL(event.source.url).origin!==scope.origin||new URL(event.source.url).pathname!==scope.pathname)throw Error('Wrong bundle');
   const names=assets();
   if(!names.length)throw Error('Static manifest unavailable');
   const urls=names.map(name=>new URL(name,scope).href);
   const cache=await caches.open(shellCache(scope));
   for(let i=0;i<urls.length;i+=4){
    const batch=urls.slice(i,i+4);
    const missing=(await Promise.all(batch.map(async url=>await cache.match(url)?null:url))).filter(Boolean);
    if(missing.length)await cache.addAll(missing.map(url=>new Request(url,{cache:'reload',credentials:'omit',redirect:'error'})));
   }
   // Cache the entry only after the assets; a partial download isn't launchable.
   await cache.add(new Request(scope.href,{cache:'reload',credentials:'omit',redirect:'error'}));
   if(releasePath.test(scope.pathname)){
    const launcher=await caches.open(launcherCache);
    await launcher.put(marker,new Response(scope.pathname));
   }
   reply.postMessage(true);
  }catch{reply.postMessage(false);}
 })());
});
self.addEventListener('fetch',event=>{
 if(event.request.method!=='GET')return;
 const url=new URL(event.request.url);
 if(url.origin!==scope.origin||!url.pathname.startsWith(scope.pathname))return;
 const nav=event.request.mode==='navigate';
 const launcher=nav&&isLauncher&&(url.pathname===launcherPath||url.pathname===launcherPath+'index.html');
 const releaseEntry=isLauncher&&nav&&releasePath.test(url.pathname.replace(/index\.html$/,''));
 const bundleEntry=isBundle&&nav&&(url.pathname===scope.pathname||url.pathname===scope.pathname+'index.html');
 const releaseAsset=isLauncher&&!nav&&/^\/INSPECTION-SERVICES\/versions\/v1\.0\.\d+\/assets\/[\w.-]+\.(?:js|mjs|css|wasm|woff2?)$/.test(url.pathname)&&!url.search;
 const asset=isBundle&&!nav&&!url.search&&assets().some(p=>url.href===new URL(p,scope).href);
 if(!launcher&&!releaseEntry&&!bundleEntry&&!releaseAsset&&!asset)return;
 event.respondWith((async()=>{
  try{return await fetch(event.request);}catch{}
  try{
   if(launcher){
    const cache=await caches.open(launcherCache);
    const path=await (await cache.match(marker))?.text();
    if(path&&releasePath.test(path)){
     const target=new URL(path,scope.origin);
     if(await caches.match(target.href,{cacheName:shellCache(target)}))return Response.redirect(target.href,302);
    }
   }else{
    const target=releaseAsset?new URL('../',url):releaseEntry?new URL('./',url):scope;
    const cached=await caches.match(nav?target.href:url.href,{cacheName:shellCache(target)});
    if(cached)return cached;
   }
  }catch{}
  return nav?offlineMessage():Response.error();
 })());
});

self.PROELITE_FIELD_SHELL=["assets/docx-preview-C4cMNdk1.js","assets/es-CpX2QYkl.js","assets/flashraw-C8GYiUt3.wasm","assets/flashraw_bindgen_gpu-11W06iXa.js","assets/flashraw_bindgen_jxl-CBymPLCc.js","assets/flashraw_bindgen_threads-EdWTt3lT.js","assets/flashraw_bindgen_threads_jxl-Bc4crtg9.js","assets/flashraw_simd-Cqf5Vs2d.wasm","assets/flashraw_simd_gpu-B-p8BQW7.wasm","assets/flashraw_simd_jxl-77VViXUN.wasm","assets/flashraw_simd_threads-C8Xz5H4x.wasm","assets/flashraw_simd_threads_jxl-DVSv04mw.wasm","assets/fontkit.es-OpdkrkhM.js","assets/index-BnrRQwyp.css","assets/index-website-honorific361.js","assets/index.es-2gA5_mS_.js","assets/pako-DGFPzxFd.js","assets/pdf-B1i4njkM.js","assets/pdf.worker.min-BpjT7ScC.js","assets/pdf.worker.min-Cr_QfRGn.mjs","assets/purify.es-BE41VYJF.js","assets/recoveryDiskWriter.worker-CS3dnswL.js","assets/thread-worker.browser-BbFoNDWM.js","assets/worker-entry.browser-Dw05pMLr.js","assets/worker.browser-CjuzIUXI.js","assets/xlsx-BYiY3CYz.js"];
