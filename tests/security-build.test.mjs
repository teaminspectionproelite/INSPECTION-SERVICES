import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {checkWebBundle,legacyPrototypePaths,removeLegacyPrototypes,removePublishedMaps,secretFindings,scanPublished} from '../scripts/security-build.mjs';
test('a prepared web release requires viewer and launcher entries and excludes source and installers',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'prepared-web-'));
 try{
  fs.mkdirSync(path.join(root,'product-icons'));
  for(const file of ['index.html','r.html','customer-report.html','proelite.webmanifest','proelite-worker.js','reset-password.html','reset-password.js','product-icons/home-192.png','product-icons/home-512.png'])fs.writeFileSync(path.join(root,file),'fixture');
  checkWebBundle(root);
  for(const file of ['package.json','source.ts','test.apk']){
   fs.writeFileSync(path.join(root,file),'fixture');
   assert.throws(()=>checkWebBundle(root),/rejected/);
   fs.unlinkSync(path.join(root,file));
  }
  fs.unlinkSync(path.join(root,'r.html'));
  assert.throws(()=>checkWebBundle(root),/rejected/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('new and archived public releases reject installer packages and native credentials',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'private-release-'));
 try{
  const version=path.join(root,'versions','v1.0.1');
  fs.mkdirSync(version,{recursive:true});
  const names=['ProElite.APK','installer.MSI','pilot.ipa','setup.exe','AuthKey_example.p8','client_secret_example.json'];
  for(const name of [...names,'r.html','home-192.png'])fs.writeFileSync(path.join(version,name),'fixture');
  for(const scanSecrets of [true,false]){
   const findings=scanPublished(root,{scanSecrets});
   assert.deepEqual(findings.map(f=>path.basename(f.path)).sort(),[...names].sort());
   assert.ok(findings.every(f=>f.reason==='private-artifact'));
  }
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('production security rules distinguish credentials and public client identifiers',()=>{
 assert.deepEqual(secretFindings('sb_publishable_example_public_identifier'),[]);
 assert.deepEqual(secretFindings('GEMINI_API_KEY="MY_GEMINI_API_KEY"'),[]);
 assert.ok(secretFindings('sb_secret_'+'A'.repeat(32)).includes('supabase-secret'));
 const token=Buffer.from('{"alg":"HS256"}').toString('base64url')+'.'+Buffer.from('{"role":"service_role"}').toString('base64url')+'.'+'B'.repeat(40);
 assert.ok(secretFindings(token).includes('service-role-jwt'));
});
test('remove only obsolete public prototypes and map files, preserve reports and other assets',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'security-gate-'));
 try{
  for(const p of [...legacyPrototypePaths,'assets/aistudio/keep.png','r.html','assets/app.js','assets/app.js.map']){
   const full=path.join(root,p);fs.mkdirSync(path.dirname(full),{recursive:true});fs.writeFileSync(full,'sample');
  }
  assert.equal(scanPublished(root).filter(x=>x.reason==='legacy-prototype').length,2);
  assert.ok(scanPublished(root).some(x=>x.reason==='source-map'));
  removeLegacyPrototypes(root);removePublishedMaps(root);
  assert.deepEqual(scanPublished(root),[]);
  assert.ok(fs.existsSync(path.join(root,'r.html')));
  assert.ok(fs.existsSync(path.join(root,'assets/aistudio/keep.png')));
  fs.writeFileSync(path.join(root,'assets/app.js'),'console.log(1);\n//# sourceMappingURL=x.map');
  assert.ok(scanPublished(root).some(x=>x.reason==='source-map-directive'));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
