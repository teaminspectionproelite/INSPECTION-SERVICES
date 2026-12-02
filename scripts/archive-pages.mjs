import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {removeLegacyPrototypes,removePublishedMaps} from './security-build.mjs';
const archive=process.env.ARCHIVE_DIR;
const build=Number(process.env.GITHUB_RUN_NUMBER);
if(!archive||!Number.isSafeInteger(build)||build<1)throw Error('Missing release settings');
const version='v1.0.'+build;
const versions=path.join(archive,'versions');
const index=path.join(archive,'release-index.json');
fs.mkdirSync(versions,{recursive:true});
const releases=fs.existsSync(index)?JSON.parse(fs.readFileSync(index,'utf8')).releases:[];
const dest=path.join(versions,version);
const metadataRef=process.env.RELEASE_METADATA_REF||'HEAD';
if(metadataRef!=='HEAD'&&!/^[a-f0-9]{40}$/.test(metadataRef))throw Error('Invalid release commit');
const commitBody=execFileSync('git',['log','-1','--format=%b',metadataRef],{encoding:'utf8'});
const notesTh=commitBody.match(/^Notes-TH:\s*(.+)$/m)?.[1]?.trim();
const notesEn=commitBody.match(/^Notes-EN:\s*(.+)$/m)?.[1]?.trim();
if(!fs.existsSync(dest)){
 fs.cpSync('dist',dest,{recursive:true});
 // Each immutable release points to the same app identity and install scope.
 const entry=path.join(dest,'index.html');
 fs.writeFileSync(entry,fs.readFileSync(entry,'utf8').replace(/href="\.\/(proelite\.webmanifest|product-icons\/home-(?:180|32)\.png)"/g,'href="../../$1"'));
 releases.push({version,build,storageSchema:2,date:new Date().toISOString(),notes:execFileSync('git',['log','-1','--format=%s',metadataRef],{encoding:'utf8'}).trim(),commit:process.env.RELEASE_METADATA_REF||process.env.GITHUB_SHA,...(notesTh?{notesTh}: {}),...(notesEn?{notesEn}: {})});
}
for(const release of releases){if(release.version==='v1.0.37'&&!release.notesTh)release.notesTh='แก้กรอบรายงาน Excel ขนาด A4 ถูกตัดด้านขวา โดยปรับให้พอดีกระดาษและกำหนดสเกลพิมพ์';}
releases.sort((a,b)=>b.build-a.build);
if(!releases.length)throw Error('No releases');
// Build 218 upgraded the existing account IndexedDB to version 2 with chunked records.
// Earlier authenticated bundles open that same database at version 1 and cannot safely read it.
const MIN_WORKSPACE_BUILD=218;
const canOpenWorkspace=r=>r.storageSchema===2&&r.build>=MIN_WORKSPACE_BUILD;
const compatible=releases.filter(canOpenWorkspace);
if(!compatible.length)throw Error('No authenticated releases');
// Keep the complete immutable history in pages-versions, but only ship the
// most recent compatible application bundles on Pages. Older entry URLs
// redirect to the approved launcher; historical customer viewers stay live.
const LIVE_WORKSPACE_LIMIT=10;
const live=compatible.slice(0,LIVE_WORKSPACE_LIMIT);
const liveVersions=new Set(live.map(r=>r.version));
console.log('Pages workspace bundles:',live.length,'of',compatible.length,'compatible archives; historical viewers retained');
const manifest={latest:compatible[0].version,releases};
fs.writeFileSync(index,JSON.stringify(manifest,null,2)+'\n');
// Root is a launcher; the newest approved release and recent fallbacks stay live.
fs.rmSync('dist',{recursive:true,force:true});
fs.cpSync(path.join(versions,manifest.latest),'dist',{recursive:true});
fs.mkdirSync('dist/versions',{recursive:true});
// Security exception: remove the two accidentally published, unauthenticated
// prototypes and debugging maps from historical snapshots too. The app entry,
// data storage schema, version metadata and report viewers remain unchanged.
for(const release of releases){
 const releaseDir=path.join(versions,release.version);
 if(fs.existsSync(releaseDir)){removeLegacyPrototypes(releaseDir);removePublishedMaps(releaseDir);}
}
removeLegacyPrototypes('dist');removePublishedMaps('dist');
for(const release of live)fs.cpSync(path.join(versions,release.version),path.join('dist/versions',release.version),{recursive:true});
// Keep older and incompatible application bundles in the archive branch.
// Their entry URLs redirect to the approved root launcher without clearing data.
// Preserve historical customer-report URLs for authenticated releases.
for(const release of releases.filter(r=>!liveVersions.has(r.version))){
 const oldPath=path.join('dist/versions',release.version);fs.mkdirSync(oldPath,{recursive:true});
 fs.writeFileSync(path.join(oldPath,'index.html'),'<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=../../"><p>กรุณาเข้าสู่ระบบผ่าน <a href="../../">เว็บไซต์หลัก</a></p>');
}
fs.writeFileSync('dist/release-index.json',JSON.stringify({latest:manifest.latest,releases:compatible},null,2)+'\n');
fs.copyFileSync('scripts/pages-launcher.html','dist/index.html');
// Customer links are separate from immutable application builds. Serve the current
// hardened viewer at existing paths too, retaining each URL fragment and expiry.
for(const release of releases.filter(r=>r.storageSchema===2)){for(const viewer of ['r.html','customer-report.html'])fs.copyFileSync(path.join('dist',viewer),path.join('dist/versions',release.version,viewer));}
