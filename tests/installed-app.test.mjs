import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {verifyInstallerDigest} from '../src/utils/installerIntegrity.ts';

const manifest = JSON.parse(readFileSync('public/proelite.webmanifest', 'utf8'));
test('all installed platforms launch the stable site and use permanent product icons', () => {
  const root = new URL('https://teaminspectionproelite.github.io/INSPECTION-SERVICES/');
  for (const key of ['id','start_url','scope']) assert.equal(new URL(manifest[key],root).href,root.href);
  for (const file of ['native/android/Launcher.java','native/windows/Launcher.cs']) {
    assert.ok(readFileSync(file,'utf8').includes('"'+root.href+'"'));
  }
  for (const icon of manifest.icons) {
    const png=readFileSync('public/'+icon.src);
    assert.equal(png.readUInt32BE(16)+'x'+png.readUInt32BE(20),icon.sizes);
  }
});
test('offline handling stays within the workspace entry points', async () => {
  const scope='https://example.test/INSPECTION-SERVICES/';
  let handler;
  vm.runInNewContext(readFileSync('public/proelite-worker.js','utf8'), {
    self:{registration:{scope},addEventListener:(_,cb)=>{handler=cb;}},URL,Response,fetch:async()=>{throw Error('offline');}
  });
  function dispatch(url,mode='navigate') {
    let response;
    handler({request:{url:new URL(url,scope).href,method:'GET',mode},respondWith:r=>{response=r;}});
    return response;
  }
  for (const entry of ['./','versions/v1.0.24/']) assert.equal((await dispatch(entry)).status,503);
  for (const other of ['r.html#share','versions/v1.0.24/customer-report.html','reset-password.html','release-index.json','https://api.example.test/']) {
    assert.equal(dispatch(other),undefined);
  }
  assert.equal(dispatch('./','cors'),undefined);
});
test('archive publication redirects incompatible workspace releases, preserves compatible pins, stable install identity and customer report entries', async () => {
  const cwd=mkdtempSync(path.join(tmpdir(),'proelite-archive-'));
  const archive=path.join(cwd,'archive');
  const git=execFileSync('git',['rev-parse','--absolute-git-dir'],{encoding:'utf8'}).trim();
  try {
    mkdirSync(path.join(cwd,'scripts'));
    const launcher=readFileSync('scripts/pages-launcher.html','utf8');
    writeFileSync(path.join(cwd,'scripts/pages-launcher.html'),launcher);
    // Historical build 54 was authenticated but opens IndexedDB at version 1.
    const oldDir=path.join(archive,'versions','v1.0.54');
    mkdirSync(oldDir,{recursive:true});
    writeFileSync(path.join(oldDir,'index.html'),'old immutable application');
    writeFileSync(path.join(archive,'release-index.json'),JSON.stringify({latest:'v1.0.54',releases:[{version:'v1.0.54',build:54,storageSchema:2}]}));
    for (const build of ['218','219']) {
      const dist=path.join(cwd,'dist');
      rmSync(dist,{recursive:true,force:true}); mkdirSync(dist);
      writeFileSync(path.join(dist,'index.html'),'<link rel="manifest" href="./proelite.webmanifest">');
      for (const name of ['r.html','customer-report.html']) writeFileSync(path.join(dist,name),'viewer'+build);
      execFileSync(process.execPath,[path.resolve('scripts/archive-pages.mjs')],{cwd,env:{...process.env,ARCHIVE_DIR:archive,GIT_DIR:git,GITHUB_RUN_NUMBER:build}});
    }
    const read=name=>readFileSync(path.join(cwd,'dist',name),'utf8');
    assert.equal(read('index.html'),launcher);
    const published=JSON.parse(read('release-index.json'));
    assert.equal(published.latest,'v1.0.219');
    assert.deepEqual(published.releases.map(r=>r.version),['v1.0.219','v1.0.218']);
    for (const release of ['v1.0.218','v1.0.219']) {
      assert.match(read('versions/'+release+'/index.html'),/href="\.\.\/\.\.\/proelite.webmanifest"/);
    }
    assert.match(read('versions/v1.0.54/index.html'),/url=\.\.\/\.\.\//);
    for(const release of ['v1.0.54','v1.0.218','v1.0.219']){
      for(const viewer of ['r.html','customer-report.html'])assert.equal(read('versions/'+release+'/'+viewer),'viewer219');
    }
    assert.equal(readFileSync(path.join(oldDir,'index.html'),'utf8'),'old immutable application');
    // The launcher must discard an unsafe remembered pin without touching workspace data.
    const script=launcher.match(/<script>([\s\S]*?)<\/script>/)[1];
    for(const [initial,expected] of [['v1.0.54','v1.0.219'],['v1.0.218','v1.0.218']]){
      let pinned=initial,destination='';
      await vm.runInNewContext(script,{
        fetch:async()=>({ok:true,json:async()=>published}),
        localStorage:{getItem:key=>{assert.equal(key,'tis_preferred_release_v1');return pinned;},setItem:(key,value)=>{assert.equal(key,'tis_preferred_release_v1');pinned=value;}},
        location:{replace:value=>{destination=value;}},
        document:{getElementById:()=>({textContent:''})}
      });
      assert.equal(pinned,expected);
      assert.equal(destination,'./versions/'+expected+'/');
    }
    // Current deployments migrate old pins which cannot show the login updater.
    const currentManifest={latest:'v1.0.257',releases:[{version:'v1.0.248',storageSchema:2},{version:'v1.0.256',storageSchema:2},{version:'v1.0.257',storageSchema:2}]};
    for(const [initial,expected] of [['v1.0.248','v1.0.257'],['v1.0.256','v1.0.256'],[null,'v1.0.257']]){
      let pinned=initial,destination='';
      await vm.runInNewContext(script,{
        fetch:async()=>({ok:true,json:async()=>currentManifest}),
        localStorage:{getItem:key=>{assert.equal(key,'tis_preferred_release_v1');return pinned;},setItem:(key,value)=>{assert.equal(key,'tis_preferred_release_v1');pinned=value;}},
        location:{replace:value=>{destination=value;}},
        document:{getElementById:()=>({textContent:''})}
      });
      assert.equal(pinned,expected);
      assert.equal(destination,'./versions/'+expected+'/');
    }
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});

test('installer distribution is admin-only and native pilot has no external browser workspace fallback',()=>{
 const sql=readFileSync('supabase/migrations/20261128092459_proelite_admin_only_installer_download.sql','utf8');
 assert.match(sql,/select public\.inspection_is_admin\(\)/);
 const account=readFileSync('src/components/AccountWorkspace.tsx','utf8');
 assert.match(account,/isAdmin&&canDownload&&!blocked&&<button type="button" data-tour="downloads"/);
 assert.match(account,/isAdmin&&canDownload&&!blocked&&!busy&&downloadsOpen/);
 const windows=readFileSync('native/windows/Launcher.cs','utf8'),android=readFileSync('native/android/Launcher.java','utf8');
 assert.match(windows,/CoreWebView2/);assert.doesNotMatch(windows,/msedge\.exe/);
 // External navigation remains denied inside the workspace. The only shell
 // launch exception is the fixed Google API-key help URL, after a user click.
 assert.match(windows,/core\.NavigationStarting\s*\+=\s*\(s,e\)\s*=>\s*\{\s*if \(!WorkspaceUri\(e\.Uri\)\) e\.Cancel = true;/);
 assert.match(windows,/u\.Host == "aistudio\.google\.com" && u\.IsDefaultPort/);
 assert.match(windows,/u\.UserInfo\.Length == 0 && u\.AbsolutePath == "\/app\/apikey" &&\s*u\.Query\.Length == 0 && u\.Fragment\.Length == 0/);
 assert.match(windows,/e\.Handled = true;\s*if \(e\.IsUserInitiated && WorkspaceUri\(core\.Source\) && IsApiKeyHelpUri\(e\.Uri\)\) OpenApiKeyHelp\(\);/);
 assert.equal((windows.match(/Process\.Start\(/g)||[]).length,1);
 assert.match(windows,/Process\.Start\(new System\.Diagnostics\.ProcessStartInfo\("https:\/\/aistudio\.google\.com\/app\/apikey"\) \{ UseShellExecute = true \}\)/);
 const guide=readFileSync('src/components/Modals.tsx','utf8');
 assert.match(guide,/href="https:\/\/aistudio\.google\.com\/app\/apikey"/);
 assert.match(guide,/navigator\.clipboard\.writeText\(helpUrl\)/);
 assert.match(android,/new WebView\(this\)/);assert.doesNotMatch(android,/Intent\.ACTION_VIEW|startActivity\(browser\)/);
});

test('admin installer dialog closes its native modal before releasing React state',()=>{
 const source=readFileSync('src/components/DownloadCenter.tsx','utf8');
 const body=source.slice(source.indexOf('  function dismiss() {'),source.indexOf('  useEffect(() => {',source.indexOf('  function dismiss() {')));
 assert.ok(body.includes('dialog.current.close()'));
 const calls=[],element={open:true,close(){calls.push('native-close');this.open=false;}};
 const context={closing:{current:false},download:{current:{abort(){calls.push('abort');}}},dialog:{current:element},onClose(){calls.push('react-close');}};
 vm.runInNewContext(body+'\ndismiss();dismiss();',context);
 assert.deepEqual(calls,['abort','native-close','react-close']);
 assert.equal(element.open,false);
 assert.match(source,/onCancel=\{event=>\{event.preventDefault\(\);dismiss\(\);\}\}/);
 assert.equal((source.match(/event.stopPropagation\(\);dismiss\(\);/g)||[]).length,2);
});

test('test packages are staged privately and are not approved releases',()=>{
 const edge=readFileSync('supabase/functions/proelite-test-installers/index.ts','utf8');
 const workflow=readFileSync('.github/workflows/native-packages.yml','utf8');
 assert.match(edge,/ROOT='candidates\/test\/'/);
 assert.match(edge,/crypto\.subtle\.verify/);
 assert.match(edge,/c\.repository_id==='1472573866'/);
 assert.match(edge,/rest\/v1\/rpc\/inspection_can_download/);
 assert.match(workflow,/id-token: write/);
 assert.match(workflow,/stage-test\.mjs windows/);
 assert.match(workflow,/stage-test\.mjs android/);
 assert.doesNotMatch(workflow,/upload-artifact/);
});

test('Android private test staging uses the actual test build filename, not the release APK',()=>{
 const build=readFileSync('native/android/build.ps1','utf8');
 const workflow=readFileSync('.github/workflows/native-packages.yml','utf8');
 const match=build.match(/else \{[\s\S]*?\$outputName='(ProElite-Inspection-test\.apk)'/);
 assert.ok(match);
 assert.ok(workflow.includes('node native/stage-test.mjs android build/native/android/'+match[1]));
 assert.ok(workflow.includes('node native/stage.mjs android build/native/android/ProElite-Inspection.apk'));
});

test('iOS is visible but unsigned pilot is not offered as a device IPA',()=>{
 const ui=readFileSync('src/components/DownloadCenter.tsx','utf8');
 assert.match(ui,/iPhone \/ iPad · IPA/);
 assert.match(ui,/Apple signing required/);
 assert.match(ui,/No installable IPA yet/);
 assert.match(ui,/Temporary free iPhone test \(PWA\)/);
 assert.match(readFileSync('native/ios/Launcher.swift','utf8'),/WKWebView/);
 assert.match(readFileSync('native/ios/build-simulator.sh','utf8'),/apple-ios15\.0-simulator/);
 assert.doesNotMatch(readFileSync('.github/workflows/ios-pilot.yml','utf8'),/upload-artifact|stage-test/);
});

test('Windows MSI wizard, desktop link and optional launch are wired to the installed executable',()=>{
 const x=readFileSync('native/windows/Product.wxs','utf8'), b=readFileSync('native/windows/build.ps1','utf8');
 assert.match(x,/WIXUI_INSTALLDIR" Value="INSTALLDIR"/);
 assert.match(x,/UIRef Id="WixUI_InstallDir"/);
 assert.match(x,/DesktopLink" Name="ProElite Inspection \(Native\)" Target="\[#AppExe\]"/);
 assert.match(x,/WixShellExecTarget" Value="\[#AppExe\]"/);
 assert.match(x,/ComponentRef Id="DesktopShortcut"/);
 assert.match(b,/-ext WixUIExtension -ext WixUtilExtension/);
});

test('private installer digest rejects modified bytes, missing manifest digest and malformed checksums',async()=>{
 const bytes=Buffer.from('test installer bytes'), sha=createHash('sha256').update(bytes).digest('hex');
 const name='ProElite-Inspection-TEST.apk';
 assert.equal(await verifyInstallerDigest(new Blob([bytes]),sha,name),true);
 assert.equal(await verifyInstallerDigest(new Blob([Buffer.from('modified installer bytes')]),sha,name),false);
 assert.equal(await verifyInstallerDigest(new Blob([bytes]),'',name),false);
 const large=Buffer.alloc(20*1024*1024+1);
 const largeDigest=createHash('sha256').update(large).digest('hex');
 const apk=new Blob([large]);
 assert.equal(await verifyInstallerDigest(apk,largeDigest,name),false);
 assert.equal(await verifyInstallerDigest(apk,largeDigest,'ProElite-Inspection-Capacitor-TEST.apk'),true);
 const edge=readFileSync('supabase/functions/proelite-test-installers/index.ts','utf8');
 assert.match(edge,/await digest\(body\)!==m.sha256/);
 assert.match(edge,/Verified build required/);
 assert.match(readFileSync('src/components/DownloadCenter.tsx','utf8'),/!await verifyInstallerDigest\(file,sha256,name\)/);
});

test('Windows proof pilot only signs domain-prefixed challenges and server requires admin',()=>{
 const win=readFileSync('native/windows/Launcher.cs','utf8'),edge=readFileSync('supabase/functions/proelite-device-proof/index.ts','utf8');
 const sql=readFileSync('supabase/migrations/20261128102052_proelite_native_device_proof_pilot.sql','utf8');
 assert.match(win,/CngExportPolicies.None/);
 assert.match(win,/WorkspaceUri\(e.Source\)/);
 assert.match(win,/proelite-device-v1:\[a-f0-9\]\{64\}/);
 assert.match(edge,/inspection_is_admin/);
 assert.match(edge,/crypto\.subtle\.verify/);
 assert.match(sql,/delete from inspection_private.native_device_challenges where user_id=p_uid and nonce=p_nonce and expires_at>now\(\)/);
 assert.match(sql,/from public,anon,authenticated/);
});

test('native Google OAuth keeps browser authorization separate from workspace navigation',()=>{
 const native=readFileSync('native/windows/GoogleDriveOAuth.cs','utf8'),ui=readFileSync('src/components/DriveSyncDialog.tsx','utf8');
 assert.match(native,/https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth/);
 assert.match(native,/new TcpListener\(IPAddress\.Loopback,0\)/);
 assert.match(native,/code_challenge_method","S256"/);
 assert.match(native,/q\["state"\]!=state/);
 assert.match(native,/AllowAutoRedirect=false/);
 assert.doesNotMatch(native,/OpenFileDialog|LoadCredential/);
 assert.match(ui,/fetchDesktopConfig\(apiUrl,publicKey,sessionToken,op.signal\)/);
 assert.match(ui,/authorizeNativeDrive\(op.signal,config\)/);
 assert.match(ui,/remembered&&remembered.id!==id/);
});

test('central desktop OAuth config uses same project, restricted mutation, and versioned native bridge',()=>{
 const sql=readFileSync('supabase/migrations/20261128122713_proelite_central_google_desktop_config.sql','utf8');
 const helper=readFileSync('src/utils/nativeDriveOAuth.ts','utf8');
 assert.match(sql,/not public\.inspection_is_admin\(\)/);
 assert.match(sql,/not public\.inspection_has_access\(\)/);
 assert.match(sql,/from public,anon,authenticated/);
 assert.match(helper,/proelite-drive-start-v2:/);
 assert.match(helper,/proelite-drive-pong-v2:/);
 assert.match(readFileSync('native/windows/Launcher.cs','utf8'),/start-v2\|cancel\|ping-v2/);
});
