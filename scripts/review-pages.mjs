import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const SHA=/^[a-f0-9]{40}$/;
const ROOT='https://teaminspectionproelite.github.io/INSPECTION-SERVICES/';
export function approvedRelease(archive){
 const m=JSON.parse(fs.readFileSync(path.join(archive,'release-index.json'),'utf8'));
 const r=m.releases.find(r=>r.version===m.latest);
 if(!r||r.storageSchema!==2||!Number.isSafeInteger(r.build)||r.build<218||r.version!=='v1.0.'+r.build||!fs.existsSync(path.join(archive,'versions',r.version,'index.html')))throw Error('No approved release to preserve');
 return r;
}
export function assertReviewBuild(html){
 if(!/<meta\s+name=["']proelite-review-capable["']\s+content=["']1["']\s*\/?\s*>/i.test(html))throw Error('Bundle lacks the admin review access gate');
}
export function assertCandidate(candidate,sha,build,stable){
 if(!SHA.test(sha)||!Number.isSafeInteger(build)||build<=stable.build||candidate?.sha!==sha||candidate?.build!==build||candidate?.version!=='v1.0.'+build)throw Error('Reviewed build changed or is no longer newer than the approved release');
}
function notes(sha){
 const body=execFileSync('git',['log','-1','--format=%b',sha],{encoding:'utf8'});
 return {notesTh:body.match(/^Notes-TH:\s*(.+)$/m)?.[1]?.trim()||'รุ่นทดลองสำหรับตรวจรับก่อนเผยแพร่',notesEn:body.match(/^Notes-EN:\s*(.+)$/m)?.[1]?.trim()||'Review build pending owner approval'};
}
async function main(){
 const mode=process.argv[2],sha=process.env.BUNDLE_SHA||'',archive=process.env.ARCHIVE_DIR||'';
 if(!archive||!SHA.test(sha))throw Error('Missing release identity');
 const stable=approvedRelease(archive);
 if(mode==='preview'){
  const build=Number(process.env.GITHUB_RUN_NUMBER);
  const candidate={sha,build,version:'v1.0.'+build,date:new Date().toISOString(),...notes(sha)};
  assertCandidate(candidate,sha,build,stable);
  assertReviewBuild(fs.readFileSync('dist/index.html','utf8'));
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'proelite-review-'));
  try{
   fs.cpSync('dist',path.join(temp,'bundle'),{recursive:true});
   // Reassemble the same approved site; never add the review build to release-index.json.
   execFileSync(process.execPath,['scripts/archive-pages.mjs'],{env:{...process.env,GITHUB_RUN_NUMBER:String(stable.build)},stdio:'inherit'});
   const dest=path.join('dist','preview',sha);
   fs.mkdirSync(path.dirname(dest),{recursive:true});
   fs.cpSync(path.join(temp,'bundle'),dest,{recursive:true});
   const entry=path.join(dest,'index.html');
   fs.writeFileSync(entry,fs.readFileSync(entry,'utf8').replace(/href="\.\/(proelite\.webmanifest|product-icons\/home-(?:180|32)\.png)"/g,'href="../../$1"'));
   fs.writeFileSync('dist/preview-index.json',JSON.stringify(candidate,null,2)+'\n');
   const approved=JSON.parse(fs.readFileSync('dist/release-index.json','utf8'));
   if(approved.latest!==stable.version||approved.releases.some(r=>r.version===candidate.version))throw Error('Preview changed approved release index');
   console.log('Review URL: '+ROOT+'preview/'+sha+'/');
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
 }else if(mode==='verify'){
  const build=Number(process.env.CANDIDATE_BUILD);
  // Only the queued, separately reauthorized job may retry an already archived exact bundle.
  // Do not ask a mutable preview pointer to prove the identity of this immutable archive.
  const retry=process.env.QUEUED_APPROVAL==='true'&&stable.build===build&&stable.commit===sha;
  if(!retry){
   const res=await fetch(ROOT+'preview-index.json?t='+Date.now(),{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!res.ok)throw Error('No live preview to approve');
   const candidate=await res.json();
   assertCandidate(candidate,sha,build,stable);
   const page=await fetch(ROOT+'preview/'+sha+'/index.html',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!page.ok)throw Error('Preview has not been deployed');
   assertReviewBuild(await page.text());
  }
  assertReviewBuild(fs.readFileSync('dist/index.html','utf8'));
 }else throw Error('Unknown review operation');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)await main();
