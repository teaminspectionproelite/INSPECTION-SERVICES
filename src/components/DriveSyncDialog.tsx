import {hasNativeDriveBridge,authorizeNativeDrive,fetchDesktopConfig,parseDesktopConfig,type DriveOAuthResult} from '../utils/nativeDriveOAuth';
import React,{useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import type {AppLanguage} from '../types/inspection';
import {openDriveStage,driveRangeBytes,type PendingDriveStage,type RangeCache} from '../utils/driveStageCache';
import {prepareProjects,clearPreparedProjects} from '../utils/verifiedProjects';
import {retryReadStage} from '../utils/driveReadStage.mjs';
import {retryDriveRead} from '../utils/driveRetry.mjs';
import {originalBackupBlob,streamOriginal} from '../utils/driveStreamOriginal';
import {downloadDriveRevision} from '../utils/driveRangeDownload';
import {withDriveDownload} from '../utils/driveDownload';
import {applyMobileRecords} from '../utils/driveMobileCopy';
import {hashWorkspaceRecords} from '../utils/driveRecordHash';
import {mirrorWorkspace} from '../utils/driveVisibleBackup';
import {mergeDriveRecords,readVisibleWorkspace,recoverVisibleRecords,validateDriveRecords,listRecoverySources,readRecoverySource,recoveryPreview,restoreSelectedProject,type DriveRecoverySource} from '../utils/driveRecovery';
import {readSyncRecords,restoreSyncRecords,workspaceStorage,flushWorkspace} from '../utils/workspaceStorage';

const SCOPE='https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive.file';
const ROOT='https://www.googleapis.com/drive/v3/files';
const MARK='tis_drive_sync_marker_v1';
// Public OAuth client identifier; never include a client secret in this web app.
const CLIENT_ID='386487455938-nda2mj55c5f3cdr8pvqmq4pu4o775fv2.apps.googleusercontent.com';
type Records=Record<string,string>;
type FileMeta={id:string;appProperties?:Record<string,string>;createdTime?:string;name?:string;size?:string};
type CloudSummary={id:string;date:string;projects:number;defects:number;legacy?:boolean};
type Snapshot={format:'TIS_DRIVE_V1';userId:string;records:Records};
type Marker={id:string;hash:string;mobile?:boolean;sourceId?:string;sentId?:string;sentHash?:string};
function readMarker():Marker|null{try{return JSON.parse(workspaceStorage.getItem(MARK)||'null');}catch{return null;}}
function isMobileReceiver(){return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)||readMarker()?.mobile===true;}
type Identity={id:string;email:string;folder?:string;lastSync?:string;lastExport?:string;lastCloud?:CloudSummary};
const LINK='tis_drive_link_v2';
const AUTO='tis_drive_auto_sync_v1';
let stopDriveOperation:(()=>void)|null=null;
function readAuto(){try{return workspaceStorage.getItem(AUTO)==='1';}catch{return false;}}
let live:{userId:string;token:string;expires:number;identity:Identity}|null=null;
export function clearDriveSession(){live=null;stopDriveOperation?.();}
function readLink():Identity|null{try{const v=JSON.parse(workspaceStorage.getItem(LINK)||'null');return v?.id&&v?.email?v:null;}catch{return null;}}
function validToken(userId:string){return live?.userId===userId&&live.expires>Date.now()+60000?live.token:'';}
type TokenClient={requestAccessToken:(options:{prompt:string})=>void};
type GIS={accounts:{oauth2:{initTokenClient:(options:{client_id:string;scope:string;login_hint?:string;callback:(response:{access_token?:string;error?:string;scope?:string;expires_in?:number|string})=>void;error_callback:()=>void})=>TokenClient}}};
function gis(){return (window as unknown as {google?:GIS}).google;}
const digestCache=new WeakMap<Records,Promise<string>>();
function hash(records:Records){
 let result=digestCache.get(records);if(!result){result=hashWorkspaceRecords(records);digestCache.set(records,result);}
 return result;
}
function equalRecords(a:Records,b:Records){const keys=Object.keys(a);return keys.length===Object.keys(b).length&&keys.every(k=>a[k]===b[k]);}
async function api(token:string,url:string,init:RequestInit={}){
 const request=()=>fetch(url,{...init,headers:{...init.headers,Authorization:'Bearer '+token},cache:'no-store'});
 const read=(init.method||'GET').toUpperCase()==='GET';
 const wait=(ms:number)=>new Promise<void>((resolve,reject)=>{
  const signal=init.signal;if(signal?.aborted){reject(Error('CANCELLED'));return;}
  const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(Error('CANCELLED'));};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},ms+Math.random()*250);
  signal?.addEventListener('abort',abort,{once:true});
 });
 const result=read?await retryDriveRead(request,wait,init.signal):await request();
 if(!result.ok){
  let reason='';try{const detail=await result.json();reason=detail.error?.errors?.[0]?.reason||detail.error?.message||'';}catch{}
  const endpoint=new URL(url),stage=endpoint.searchParams.get('alt')==='media'?'download':endpoint.pathname.endsWith('/files')?'list':endpoint.pathname.endsWith('/about')?'account':'file metadata';
  throw Error('Google Drive HTTP '+result.status+(reason?' · '+reason.slice(0,180):'')+' · '+stage+(read&&[429,500,502,503,504].includes(result.status)?' · retried 4 times':''));
 }
 return result;
}
const PROJECTS='tis_wl_projects_v10',BRAND='tis_wl_brand_v10',REPORT='tis_report_book_v1_';
const countCache=new WeakMap<Records,{projects:number;defects:number}>();
function counts(records:Records){
 const known=countCache.get(records);if(known)return known;
 const p=prepareProjects(records[PROJECTS]||'[]');
 const c={projects:p.length,defects:p.reduce((n,x)=>n+x.defects.length,0)};countCache.set(records,c);return c;
}
function cloudInfo(file:FileMeta,records?:Records):CloudSummary|null{
 const p=file.appProperties||{};
 const c=records?counts(records):{projects:Number(p.projects),defects:Number(p.defects)};
 if(!file.createdTime||!Number.isFinite(Date.parse(file.createdTime))||!Number.isSafeInteger(c.projects)||!Number.isSafeInteger(c.defects)||c.projects<0||c.defects<0)return null;
 return {id:file.id,date:file.createdTime,...c,legacy:p.tisJson!=='1'};
}
async function files(token:string,userId:string,signal?:AbortSignal,explicitChoice=false){
 // New visible JSON revisions are authoritative after migration. Legacy appData remains readable.
 for(const space of ['drive','appDataFolder']){
  const all:FileMeta[]=[];let next='';
  do{
   const q=new URLSearchParams({spaces:space,q:"trashed = false and appProperties has { key='tisUser' and value='"+userId+"' }"+(space==='drive'?" and appProperties has { key='tisJson' and value='1' }":''),fields:'nextPageToken,incompleteSearch,files(id,name,size,createdTime,appProperties)',pageSize:'100',orderBy:'createdTime desc'});
   if(next)q.set('pageToken',next);
   const json=await (await api(token,ROOT+'?'+q,{signal})).json();
   if(json.incompleteSearch===true)throw Error('Google Drive HTTP 503 · incomplete file search');
   all.push(...(json.files||[]));next=json.nextPageToken||'';
   if(space==='drive'&&all.length)break;
  }while(next);
  if(!all.length)continue;
  if(space==='drive'){
   // Immutable revisions are retained; Drive's server timestamp determines latest.
   return all.sort((a,b)=>Date.parse(b.createdTime||'')-Date.parse(a.createdTime||'')||b.id.localeCompare(a.id))[0];
  }
  const parents=new Set(all.map(f=>f.appProperties?.parent).filter(Boolean));
  const heads=all.filter(f=>!parents.has(f.id));
  if(heads.length!==1){if(explicitChoice&&heads.length)return heads.sort((a,b)=>Date.parse(b.createdTime||'')-Date.parse(a.createdTime||'')||b.id.localeCompare(a.id))[0];throw Error('CONFLICT');}
  return heads[0];
 }
 return undefined;
}
async function linkedFile(token:string,userId:string,sourceId:string,kind:'mobile'|'edit',signal:AbortSignal):Promise<FileMeta|undefined>{
 if(!/^[A-Za-z0-9_-]+$/.test(sourceId))throw Error('Invalid source ID');
 const tag=kind==='mobile'?'tisMobile':'tisMobileEdit';
 const q=new URLSearchParams({spaces:'drive',q:"trashed = false and appProperties has { key='tisUser' and value='"+userId+"' } and appProperties has { key='"+tag+"' and value='1' } and appProperties has { key='source' and value='"+sourceId+"' }",fields:'files(id,name,createdTime,appProperties,size)',pageSize:'100',orderBy:'createdTime desc'});
 const data=await (await api(token,ROOT+'?'+q,{signal})).json();
 return (data.files||[]).find((f:FileMeta)=>f.appProperties?.source===sourceId&&f.appProperties?.tisUser===userId&&f.appProperties?.[tag]==='1'&&(kind!=='mobile'||f.appProperties?.lossless==='1'));
}
async function parseSnapshotBlob(blob:Blob){
 const head=new Uint8Array(await blob.slice(0,2).arrayBuffer());
 if(head[0]===31&&head[1]===139){
  if(typeof DecompressionStream==='undefined')throw Error('Browser does not support lossless gzip. Update Safari or Chrome.');
  return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).json();
 }
 return new Response(blob).json();
}
async function readSnapshot(token:string,userId:string,id:string,signal?:AbortSignal,progress?:(received:number,total:number)=>void):Promise<Snapshot>{
 const response=await api(token,ROOT+'/'+encodeURIComponent(id)+'?alt=media',{signal});
 let data=await withDriveDownload(response,parseSnapshotBlob,signal,progress);
 if(data.userId!==userId)throw Error('Backup account mismatch');
 if(data.format==='TIS_DRIVE_V1')return {...data,records:validateDriveRecords(data.records)};
 if(data.format!=='TIS_HOME_INSPECTION_BACKUP_V10'||!Array.isArray(data.projects)||!data.reportBooks||typeof data.reportBooks!=='object')throw Error('Invalid JSON backup');
 const expectedHash=data.contentHash;
 const records:Records={[PROJECTS]:JSON.stringify(data.projects)};
 if(data.brand&&typeof data.brand==='object')records[BRAND]=JSON.stringify(data.brand);
 for(const [id,report] of Object.entries(data.reportBooks))records[REPORT+id]=JSON.stringify(report);
 if(data.projects.some((p:{id?:unknown;floors?:unknown;defects?:unknown})=>!p||typeof p.id!=='string'||!Array.isArray(p.floors)||!Array.isArray(p.defects))||new Set(data.projects.map((p:{id:string})=>p.id)).size!==data.projects.length)throw Error('Invalid cloud projects');
 for(const report of Object.values(data.reportBooks))if(!report||typeof report!=='object'||Array.isArray(report))throw Error('Invalid report data');
 countCache.set(records,{projects:data.projects.length,defects:data.projects.reduce((n:number,p:{defects:unknown[]})=>n+p.defects.length,0)});
 data=null;
 if(expectedHash!==await hash(records))throw Error('JSON backup integrity check failed');
 return {format:'TIS_DRIVE_V1',userId,records};
}
async function readOriginalStream(token:string,userId:string,file:FileMeta,signal:AbortSignal,progress:(received:number,total:number)=>void,verifying:()=>void,cache?:RangeCache):Promise<Snapshot>{
 const url=ROOT+'/'+encodeURIComponent(file.id)+'?alt=media';
 const response=await downloadDriveRevision(Number(file.size),range=>api(token,url,{signal,headers:range?{Range:range}:undefined}),signal,cache);
 const data=await streamOriginal(response,signal,progress);
 if(data.userId!==userId)throw Error('Backup account mismatch');
 verifying();
 if(data.contentHash!==await hash(data.records))throw Error('Original JSON integrity check failed');
 return {format:'TIS_DRIVE_V1',userId,records:data.records};
}
async function jsonFolder(token:string,userId:string,signal?:AbortSignal){
 const q=new URLSearchParams({spaces:'drive',q:"trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='tisOwner' and value='"+userId+"' } and appProperties has { key='tisFolder' and value='latest-json' }",fields:'files(id)',pageSize:'100'});
 const matches=await (await api(token,ROOT+'?'+q,{signal})).json();
 if(matches.files?.[0]?.id)return matches.files[0].id as string;
 const folder=await (await api(token,ROOT+'?fields=id',{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'TIS - Latest JSON backups',mimeType:'application/vnd.google-apps.folder',appProperties:{tisOwner:userId,tisFolder:'latest-json'}})})).json();
 if(!folder.id)throw Error('Drive folder not confirmed');return folder.id as string;
}
async function upload(token:string,userId:string,records:Records,parent:string,signal?:AbortSignal,progress?:(sent:number,total:number)=>void,variant?:{kind:'mobile'|'edit'|'full';source?:string;base?:string;ack?:string}){
 validateDriveRecords(records);
 const folder=await jsonFolder(token,userId,signal);
 const exportedAt=new Date().toISOString(),contentHash=await hash(records),c=counts(records);
 const variantProps:Record<string,string>=variant?.kind==='mobile'?{tisMobile:'1',source:variant.source!,lossless:'1'}:variant?.kind==='edit'?{tisMobileEdit:'1',source:variant.source!,base:variant.base!}:{tisJson:'1',...(variant?.ack?{mobileAck:variant.ack}:{})};
 const raw=originalBackupBlob(records,userId,exportedAt,contentHash);
 const compressed=!!variant&&(variant.kind==='mobile'||variant.kind==='edit')&&typeof CompressionStream!=='undefined'&&typeof DecompressionStream!=='undefined';
 const payload=compressed?await new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).blob():raw;
 if(signal?.aborted)throw Error('CANCELLED');
 const mime=compressed?'application/gzip':'application/json';
 const metadata={name:(variant?.kind==='mobile'?'TIS_MobileBackup_':variant?.kind==='edit'?'TIS_MobileEdits_':'TIS_FullBackup_')+exportedAt.replace(/[:.]/g,'-')+(compressed?'.json.gz':'.json'),parents:[folder],mimeType:mime,appProperties:{tisUser:userId,...variantProps,parent:parent||'root',projects:String(c.projects),defects:String(c.defects),hash:contentHash}};
 const fields='id,createdTime,appProperties,size';
 const start=await api(token,'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields='+fields,{method:'POST',signal,headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':mime,'X-Upload-Content-Length':String(payload.size)},body:JSON.stringify(metadata)});
 const location=start.headers.get('Location');
 if(!location)throw Error('Drive did not return an upload session');
 const session=new URL(location);
 if(session.protocol!=='https:'||!['www.googleapis.com','content.googleapis.com'].includes(session.hostname)||session.username||session.password)throw Error('Invalid Drive upload session');
 const chunk=4*1024*1024;let offset=0,attempts=0;let data:FileMeta|undefined;
 async function put(range:string,body?:Blob){
  return fetch(session.href,{method:'PUT',signal,headers:{Authorization:'Bearer '+token,'Content-Range':range,'Content-Type':mime},body,cache:'no-store'});
 }
 function acknowledged(res:Response){
  const range=res.headers.get('Range');if(!range)return 0;
  const m=/^bytes=0-(\d+)$/.exec(range);if(!m)throw Error('Invalid Drive upload range');
  const n=Number(m[1])+1;if(!Number.isSafeInteger(n)||n>payload.size)throw Error('Invalid Drive upload offset');return n;
 }
 progress?.(0,payload.size);
 while(!data){
  if(signal?.aborted)throw Error('CANCELLED');
  const end=Math.min(payload.size,offset+chunk);
  let res:Response|undefined;
  try{res=await put('bytes '+offset+'-'+(end-1)+'/'+payload.size,payload.slice(offset,end));}catch(e){if(signal?.aborted)throw e;}
  if(!res||res.status===429||res.status>=500){
   if(++attempts>4)throw Error('Drive upload interrupted; retry from the computer with the latest work');
   await new Promise<void>(resolve=>setTimeout(resolve,Math.min(4000,500*2**attempts)));
   if(signal?.aborted)throw Error('CANCELLED');
   try{res=await put('bytes */'+payload.size);}catch(e){if(signal?.aborted)throw e;continue;}
   if(res.status===429||res.status>=500)continue;
  }
  if(res.status===308){
   const next=acknowledged(res);
   if(next<=offset){if(++attempts>4)throw Error('Drive upload made no progress');}else attempts=0;
   offset=next;progress?.(offset,payload.size);
   if(offset===payload.size){
    const status=await put('bytes */'+payload.size);if(!status.ok)throw Error('Drive upload completion not confirmed');data=await status.json() as FileMeta;
   }
   continue;
  }
  if(!res.ok){let reason='';try{const detail=await res.json();reason=detail.error?.errors?.[0]?.reason||detail.error?.message||'';}catch{}throw Error('Google Drive HTTP '+res.status+(reason?' · '+reason.slice(0,180):''));}
  data=await res.json() as FileMeta;
 }
 if(typeof data.id!=='string')throw Error('Upload not confirmed');
 // Confirm actual stored file metadata, not just the upload request.
 const saved=await (await api(token,ROOT+'/'+encodeURIComponent(data.id)+'?fields='+fields,{signal})).json() as FileMeta;
 if(saved.id!==data.id||saved.appProperties?.tisUser!==userId||saved.appProperties?.hash!==contentHash||Object.entries(variantProps).some(([k,v])=>saved.appProperties?.[k]!==v)||Number(saved.size)!==payload.size||!cloudInfo(saved,records))throw Error('Drive file size or hash metadata not confirmed');
 progress?.(payload.size,payload.size);data=saved;
 return data;
}
export function DriveSyncDialog({userId,lang,visible,paused,canAutoRestore,onClose,onRestored,onOpen,onBusyChange,apiUrl,publicKey,sessionToken,isAdmin}:{userId:string;lang:AppLanguage;visible:boolean;paused:boolean;apiUrl:string;publicKey:string;sessionToken:string;isAdmin:boolean;canAutoRestore:()=>boolean;onClose:()=>void;onRestored:()=>void;onOpen:()=>void;onBusyChange:(busy:boolean)=>void}){
 const tr=(th:string,en:string)=>lang==='en'?en:th;
 const [configBusy,setConfigBusy]=useState(false);
 const [configNotice,setConfigNotice]=useState('');
 const [desktopSetup,setDesktopSetup]=useState<'checking'|'missing'|'configured'|'unavailable'>('checking');
 const [desktopSetupAttempt,setDesktopSetupAttempt]=useState(0);
 useEffect(()=>{
  if(!isAdmin||!visible||configBusy)return;
  const controller=new AbortController();
  setDesktopSetup('checking');
  void fetchDesktopConfig(apiUrl,publicKey,sessionToken,controller.signal).then(()=>{
   if(!controller.signal.aborted)setDesktopSetup('configured');
  }).catch(e=>{
   if(!controller.signal.aborted)setDesktopSetup(e instanceof Error&&e.message==='CONFIG_REQUIRED'?'missing':'unavailable');
  });
  return()=>controller.abort();
 },[isAdmin,visible,configBusy,apiUrl,publicKey,sessionToken,desktopSetupAttempt]);
 async function configureDesktop(file:File){
  if(!isAdmin||configBusy||busy)return;
  setConfigBusy(true);setConfigNotice('');
  try{
   if(file.size>65536)throw Error('CONFIG_INVALID');
   const input=JSON.parse(await file.text());if(!input?.installed)throw Error('CONFIG_INVALID');
   const c=parseDesktopConfig(input.installed);
   if(!window.confirm(tr('บันทึก OAuth Desktop ของโปรเจกต์เดิมเป็นการตั้งค่าส่วนกลางสำหรับผู้ซื้อทุกคนหรือไม่? ไม่ใช่รหัสผ่าน Google ของคุณ','Save the original project Desktop OAuth client as the shared configuration for all licensed users? This is not your Google password.')))return;
   const r=await fetch(apiUrl+'/rest/v1/rpc/inspection_set_google_desktop_config',{method:'POST',headers:{apikey:publicKey,Authorization:'Bearer '+sessionToken,'Content-Type':'application/json'},body:JSON.stringify({p_client_id:c.client_id,p_client_secret:c.client_secret}),cache:'no-store',signal:AbortSignal.timeout(15000)});
   if(!r.ok||await r.json()!==true)throw Error('SAVE_FAILED');
   setConfigNotice(tr('บันทึกส่วนกลางแล้ว กดยืนยัน Google ได้เลย ผู้ซื้อไม่ต้องเลือกไฟล์','Shared configuration saved. Authorize Google now; buyers do not select a file.'));
  }catch{setConfigNotice(tr('บันทึกไม่ได้ ต้องใช้ไฟล์ OAuth Desktop app จาก Google Cloud โปรเจกต์เดิม และบัญชี Admin ที่ยังมีสิทธิ์','Cannot save. Use a Desktop app OAuth JSON from the original Google Cloud project and an active admin account.'));}
  finally{setConfigBusy(false);}
 }
 const [ready,setReady]=useState(!!gis()),[,setToken]=useState(()=>validToken(userId)),[busy,setBusy]=useState(false),[msg,setMsg]=useState('');
 const phaseKey='tis-drive-phase:'+userId;
 const pendingKey='tis-drive-resume:'+userId;
 const clearIntent=()=>{try{sessionStorage.removeItem(pendingKey);}catch{}};
 const [link,setLink]=useState<Identity|null>(readLink);
 useEffect(()=>{try{sessionStorage.removeItem(pendingKey);const previous=sessionStorage.getItem(phaseKey);if(previous&&previous!=='done'){autoHold.current=true;setMsg(tr('หยุดโหลดต่ออัตโนมัติเพื่อป้องกันหน้าเว็บวนซ้ำ · ขั้นล่าสุด: ','Automatic resume stopped to prevent a reload loop · Last stage: ')+previous+tr(' · ไฟล์ต้นฉบับยังอยู่',' · Original backup retained'));}}catch{}},[phaseKey,pendingKey]);
 function phase(value:string){try{sessionStorage.setItem(phaseKey,value);}catch{}}
 const [cloud,setCloud]=useState<CloudSummary|null>(()=>readLink()?.lastCloud||null);
 const [checkedAt,setCheckedAt]=useState('');
 const [localSummary,setLocalSummary]=useState<{projects:number;defects:number}|null>(null);
 const [advanced,setAdvanced]=useState(false);
 useEffect(()=>{if(!visible)return;let done=false;const refresh=()=>{void readSyncRecords().then(records=>{if(!done)setLocalSummary(counts(records));}).catch(()=>{if(!done)setLocalSummary(null);});};refresh();window.addEventListener('tis-workspace-sync-change',refresh);return()=>{done=true;window.removeEventListener('tis-workspace-sync-change',refresh);};},[visible]);
 const active=useRef(true);
 const [auto,setAuto]=useState(readAuto);
 const autoHold=useRef((()=>{try{const last=sessionStorage.getItem(phaseKey);return !!last&&last!=='done';}catch{return false;}})());
 const safeRestoreRef=useRef(canAutoRestore);safeRestoreRef.current=canAutoRestore;
 const [autoRunning,setAutoRunning]=useState(false);
 const operation=useRef<AbortController|null>(null);
 const [cancelling,setCancelling]=useState(false);
 const [applyingRestore,setApplyingRestore]=useState(false);
 const [sources,setSources]=useState<DriveRecoverySource[]>([]);
 const [selectedSource,setSelectedSource]=useState<DriveRecoverySource|null>(null);
 const [recoveryData,setRecoveryData]=useState<Records|null>(null);
 const [preview,setPreview]=useState<ReturnType<typeof recoveryPreview>>([]);
 const [recoveryOpen,setRecoveryOpen]=useState(false);
 const [restoreMode,setRestoreMode]=useState<'copy'|'replace'>('copy');
 useEffect(()=>{if(!busy)return;const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[busy]);
 const check=(op:AbortController)=>{if(!active.current||operation.current!==op||op.signal.aborted)throw Error('CANCELLED');};
 function end(op:AbortController){if(operation.current!==op)return;clearPreparedProjects();operation.current=null;if(active.current){setBusy(false);setCancelling(false);setAutoRunning(false);}}
 function cancel(){const op=operation.current;if(!op)return;clearIntent();autoHold.current=true;op.abort();if(operation.current!==op)return;setCancelling(true);setMsg(tr('กำลังหยุดงานที่เหลือ… หากกำลังบันทึกชุดข้อมูล จะรอให้บันทึกเสร็จก่อน','Stopping remaining work… An in-flight workspace commit may finish first.'));}
 function cancelled(op:AbortController){if(active.current&&operation.current===op)setMsg(tr('ยกเลิกแล้ว ข้อมูลที่บันทึกและไฟล์ที่ส่งสำเร็จยังอยู่ ตรวจสอบสถานะได้โดยกดซิงค์อีกครั้ง','Cancelled. Saved work and completed files are retained. Sync again to check the latest state.'));}
 useEffect(()=>{
  active.current=true;
  const stop=()=>{operation.current?.abort();};stopDriveOperation=stop;
  return()=>{active.current=false;stop();if(stopDriveOperation===stop)stopDriveOperation=null;};
 },[]);
 useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
 useEffect(()=>{
  if(!visible)return;
  if(hasNativeDriveBridge()){setReady(true);return;}
  let script=document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
  const loaded=()=>{if(active.current)setReady(!!gis());};
  const failed=()=>{if(active.current)setMsg('Google Identity Services could not load');};
  if(gis())setReady(true);
  else{
   if(!script){script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;document.head.appendChild(script);}
   script.addEventListener('load',loaded);script.addEventListener('error',failed);
  }
  return()=>{script?.removeEventListener('load',loaded);script?.removeEventListener('error',failed);};
 },[visible]);
 async function saveLink(value:Identity){
   if(!active.current)return;
   workspaceStorage.setItem(LINK,JSON.stringify(value));
   if(!await flushWorkspace())throw Error('Local connection settings could not be saved');
   if(active.current){setLink(value);if(live?.userId===userId)live.identity=value;}
 }
 function connect(action:'connect'|'sync'|'download'|'export'|'recover'|'browse'|'publish'='connect',choose=false){
  if(configBusy)return;
  if(operation.current){setMsg(tr('กำลังทำงานอยู่ กรุณารอหรือกดยกเลิก','An operation is already running. Wait or cancel it.'));return;}
  if(paused){setMsg(tr('ปิดหน้าต่างจัดการบัญชีก่อนซิงค์','Close account management before syncing.'));return;}
  const native=hasNativeDriveBridge();
  if(!native&&!gis()){setMsg(tr('Google ยังโหลดไม่สำเร็จ กรุณาเปิดหน้าซิงค์ใหม่','Google sign-in is not ready. Reopen sync settings.'));return;}
  autoHold.current=false;
  const op=new AbortController();operation.current=op;setBusy(true);setCancelling(false);setMsg(tr('กำลังตรวจสิทธิ์ Google Drive…','Checking Google Drive authorization…'));
  const run=async(access:string)=>{
   try{check(op);if(action==='export')await exportFiles(access,op);else if(action==='recover')await recoverBackup(access,op);else if(action==='browse')await browseBackups(access,op);else if(action==='publish')await publishLatest(access,op);else if(action!=='connect')await sync(action==='download',access,op);}
   catch(e){handleError(e,op);}finally{end(op);}
  };
  if(!choose&&validToken(userId)){void run(validToken(userId));return;}
  const remembered=readLink();
  setToken('');live=null;
  // OAuth popup cannot be closed programmatically; cancellation ignores its late response.
  let authorizing=true;
  op.signal.addEventListener('abort',()=>{if(authorizing){cancelled(op);end(op);}},{once:true});
  try{
   const callback=async (r:DriveOAuthResult)=>{
    if(!active.current||operation.current!==op||op.signal.aborted)return;
    authorizing=false;
    try{
      if(!r.access_token||r.error||!SCOPE.split(' ').every(scope=>r.scope?.split(' ').includes(scope)))throw Error(tr('กรุณาอนุญาตสิทธิ์ Google Drive ทั้งสองรายการ','Please grant both requested Drive permissions.'));
      const access=r.access_token;
      const info=await (await api(access,'https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress)',{signal:op.signal})).json();
      check(op);
      const id=info.user?.permissionId,email=info.user?.emailAddress;
      if(typeof id!=='string'||typeof email!=='string'||!id||!email)throw Error('Cannot verify Google account');
      if(remembered&&remembered.id!==id)throw Error(tr('บัญชี Google ไม่ตรงกับบัญชีที่ผูกไว้ กรุณาเลือกบัญชีเดิม','Google account differs from the linked account. Select the original account.'));
      const next:Identity={...remembered,id,email};
      live={userId,token:access,expires:Date.now()+Math.max(0,Number(r.expires_in)||0)*1000,identity:next};
      await saveLink(next);check(op);setToken(access);
      if(action==='connect'){
       const current=await readSyncRecords();check(op);
       if(counts(current).projects===0&&!Object.keys(current).some(k=>k.startsWith(REPORT)))await sync(true,access,op);
       else setMsg(tr('ยืนยัน Google สำเร็จ เลือกส่งหรือโหลด JSON ได้เลย','Google authorized. Choose send or load JSON.'));
      }
      else if(action==='export')await exportFiles(access,op);
      else if(action==='recover')await recoverBackup(access,op);
      else if(action==='browse')await browseBackups(access,op);
      else if(action==='publish')await publishLatest(access,op);
      else await sync(action==='download',access,op);
    }catch(e){handleError(e,op);}finally{end(op);}
   };
   if(native){
     setMsg(tr('กำลังโหลดการตั้งค่า Google ส่วนกลาง จากนั้นยืนยัน Google ในเบราว์เซอร์แล้วกลับเข้าโปรแกรม','Loading shared Google configuration. Authorize in your browser, then return to ProElite.'));
     void fetchDesktopConfig(apiUrl,publicKey,sessionToken,op.signal).then(config=>{check(op);return authorizeNativeDrive(op.signal,config);}).then(callback).catch(e=>{if(!active.current||operation.current!==op)return;const code=e instanceof Error?e.message:'';if(code==='CONFIG_REQUIRED'||code==='CONFIG_INVALID')setMsg(tr('ยังไม่มีการตั้งค่า Google ส่วนกลาง ให้ Admin ตั้งค่าเพียงครั้งเดียว ผู้ซื้อไม่ต้องเลือกไฟล์','Shared Google setup is missing. An administrator must configure it once; buyers do not select files.'));else if(code==='CONFIG_UNAVAILABLE')setMsg(tr('โหลดการตั้งค่าส่วนกลางไม่สำเร็จ ตรวจอินเทอร์เน็ตและสิทธิ์บัญชี','Cannot load shared configuration. Check connection and license.'));else if(code==='NATIVE_UPDATE_REQUIRED'||code==='NATIVE_TIMEOUT')setMsg(tr('กรุณาติดตั้ง MSI รุ่นล่าสุดเพื่อยืนยัน Google ในโปรแกรม Windows','Install the latest MSI to authorize Google in native Windows.'));else if(code==='TOKEN_EXCHANGE')setMsg(tr('แลกรหัส Google ไม่สำเร็จ ตรวจ OAuth Desktop client และสิทธิ์ Google Cloud','Google token exchange failed. Check Desktop OAuth client and Google Cloud access.'));else if(code==='CANCELLED')setMsg(tr('ยกเลิกการยืนยัน Google','Google authorization cancelled'));else handleError(e,op);end(op);});
   }else gis()!.accounts.oauth2.initTokenClient({client_id:CLIENT_ID,scope:SCOPE,...(!choose&&remembered?{login_hint:remembered.email}:{}),callback,error_callback:()=>{if(active.current&&operation.current===op){setMsg(tr('ยกเลิกหรือเปิดหน้าต่าง Google ไม่สำเร็จ','Google connection cancelled or popup failed'));end(op);}}}).requestAccessToken({prompt:!choose&&remembered?'':'select_account'});
  }catch(e){handleError(e,op);end(op);}
 }
 function handleError(e:unknown,op:AbortController){
  if(!active.current||operation.current!==op)return;
  if(op.signal.aborted){cancelled(op);return;}
  const message=e instanceof Error?e.message:String(e);
  if(/Google Drive HTTP (429|500|502|503|504)\b/.test(message)){setMsg(tr('Drive ตอบกลับผิดพลาดชั่วคราว ระบบลองอ่านใหม่แล้ว ข้อมูลเดิมไม่ถูกลบ · ','Drive request failed; reads were retried. Existing backups are not deleted · ')+message);return;}
  if(message==='CONFLICT'){autoHold.current=true;setMsg(tr('พบข้อมูลคนละชุดหรือแก้ไขทั้งสองเครื่อง ระบบหยุดซิงค์เพื่อไม่เขียนทับ กรุณาสำรอง JSON และติดต่อผู้ดูแล','Different or concurrent changes detected. Sync stopped to prevent overwriting. Export JSON and contact support.'));}
  else{if(message.includes('401')){live=null;setToken('');}setMsg(tr('ดำเนินการไม่สำเร็จ: ','Operation failed: ')+message);}
 }
   async function exportFiles(token:string,op:AbortController){
  const records=await readSyncRecords();check(op);
  if(!window.confirm(tr('ส่งสำเนาแฟ้มงานและรูปภาพที่บันทึกแล้วไปยัง My Drive หรือไม่?','Send visible copies of saved projects and images to My Drive?')))return;
  check(op);
  setMsg(tr('กำลังตรวจสอบไฟล์ที่เคยส่ง…','Checking existing files…'));
  const folder=await mirrorWorkspace(token,userId,records,()=>active.current&&operation.current===op&&!op.signal.aborted,(done,total)=>{if(active.current&&operation.current===op&&!op.signal.aborted)setMsg(tr('ส่งไฟล์ / ตรวจสอบแล้ว ','Exported / checked ')+done+'/'+total);},op.signal);
  check(op);
  const identity=readLink();if(!identity)throw Error('Missing Google account link');
  await saveLink({...identity,folder,lastExport:new Date().toISOString()});check(op);
  setMsg(tr('ส่งไฟล์ไป Google Drive สำเร็จ','Visible Drive export completed'));
 }
 async function browseBackups(token:string,op:AbortController,autoPreview=false){
  autoHold.current=true;setAdvanced(true);setRecoveryOpen(true);setSources([]);setSelectedSource(null);setRecoveryData(null);setPreview([]);
  setMsg(tr('กำลังค้นหาสำรอง Workspace และข้อมูลโครงการใน Drive…','Finding workspace and project backups…'));
  const result=await listRecoverySources(token,userId,op.signal);check(op);setSources(result);
  setMsg(result.length?tr('พบไฟล์สำรอง '+result.length+' ไฟล์ เลือกฉบับเพื่อตรวจจำนวน Defect','Found '+result.length+' backups. Select a version to compare defect counts.'):tr('ไม่พบไฟล์สำรอง JSON ของบัญชีนี้ ตรวจบัญชีโปรแกรมและบัญชี Google ทั้งสองเครื่อง','No JSON backups for this account. Check both app and Google accounts on both devices.'));
  if(autoPreview&&result.length){const source=result.find(x=>x.kind==='json'||x.kind==='workspace')||result[0];setSelectedSource(source);const data=await readRecoverySource(token,userId,source,op.signal);check(op);const local=await readSyncRecords();check(op);setRecoveryData(data);setPreview(recoveryPreview(local,data));setRestoreMode('copy');setMsg(tr('พบข้อมูลสำรอง ตรวจจำนวน Defect ด้านล่างแล้วเลือกกู้คืนแฟ้มที่ต้องการ','Backup found. Compare defect counts below and select a project to restore.'));}
 }
 async function inspectBackup(source:DriveRecoverySource){
  if(operation.current)return;
  const token=validToken(userId);if(!token){setMsg(tr('สิทธิ์ Google หมดอายุ กรุณากดค้นหาไฟล์สำรองใหม่','Google authorization expired. Search backups again.'));return;}
  const op=new AbortController();operation.current=op;setBusy(true);setCancelling(false);setSelectedSource(source);setRecoveryData(null);setPreview([]);setRestoreMode('copy');
  try{setMsg(tr('กำลังอ่านข้อมูลสำรอง…','Reading backup…'));const data=await readRecoverySource(token,userId,source,op.signal);check(op);
   const local=await readSyncRecords();check(op);setPreview(recoveryPreview(local,data));setRecoveryData(data);setMsg(tr('อ่านข้อมูลสำรองแล้ว เลือกแฟ้มที่ต้องการกู้คืน','Backup read. Select a project to restore.'));
  }catch(e){handleError(e,op);}finally{end(op);}
 }
 async function restoreProject(id:string){
  if(operation.current||!recoveryData||!selectedSource)return;
  const op=new AbortController();operation.current=op;setBusy(true);setCancelling(false);autoHold.current=true;
  try{
   if(!safeRestoreRef.current())throw Error(tr('กลับหน้าแฟ้มโครงการก่อนกู้คืน','Return to the project list before recovery.'));
   const current=await readSyncRecords();check(op);
   const item=recoveryPreview(current,recoveryData).find(x=>x.id===id);if(!item)throw Error('Project not found');
   if(item.identical){setMsg(tr('ข้อมูลฉบับนี้มีอยู่ในเครื่องแล้ว','This version already exists locally.'));return;}
   const mode=selectedSource.kind==='project'?'copy':restoreMode;
   if(!window.confirm(tr('กู้คืน '+item.name+' จาก Drive '+item.cloudCount+' ข้อ'+(item.localCount===null?'':mode==='replace'?' แทนที่ฉบับในเครื่อง '+item.localCount+' ข้อ โดยเก็บข้อมูลก่อนกู้คืนไว้':' เป็นแฟ้มแยก โดยคงฉบับเดิม '+item.localCount+' ข้อ')+' หรือไม่?','Restore '+item.name+' ('+item.cloudCount+' defects)'+(item.localCount===null?'':mode==='replace'?' replacing the local '+item.localCount+' defects; previous data is retained':' as a separate copy')+'?')))return;
   check(op);if(!safeRestoreRef.current())throw Error('Workspace is not idle');
   const result=restoreSelectedProject(current,recoveryData,id,mode);
   flushSync(()=>setApplyingRestore(true));
   try{
    check(op);if(!safeRestoreRef.current())throw Error('Workspace is not idle');
    await restoreSyncRecords(result.records,current,workspaceStorage.getItem(MARK)||'null');
    if(active.current){onRestored();setPreview(recoveryPreview(result.records,recoveryData));setMsg(tr('กู้คืน '+result.name+' สำเร็จ · '+result.count+' Defect — ตรวจสอบแฟ้มก่อนกดซิงค์อีกครั้ง','Restored '+result.name+' · '+result.count+' defects. Verify before syncing again.'));}
   }finally{if(active.current)setApplyingRestore(false);}
  }catch(e){handleError(e,op);}finally{end(op);}
 }
 async function recoverBackup(token:string,op:AbortController,automatic=false){
  setMsg(tr('กำลังค้นหาไฟล์ข้อมูลสำรองบน Google Drive…','Looking for a Drive workspace backup…'));
  const current=await readSyncRecords();check(op);
  const backup=await readVisibleWorkspace(token,userId,op.signal);check(op);
  if(!backup){setMsg(tr('ไม่พบไฟล์ Workspace JSON ที่โปรแกรมเคยสำรองไว้ รูปภาพอย่างเดียวไม่สามารถกู้คืนหมุดและรายละเอียดทั้งหมดได้','No app-created Workspace JSON backup found. Photos alone cannot restore all pins and details.'));return false;}
  if(!safeRestoreRef.current()){setMsg(tr('พบไฟล์สำรอง กรุณากลับหน้าแฟ้มโครงการเพื่อรับข้อมูล','Backup found. Return to the project list to recover it.'));return false;}
  const result=recoverVisibleRecords(current,backup.records,false);
  if(!result.recovered.length){setMsg(result.conflicts.length?tr('พบแฟ้มชื่อเดียวกันแต่ข้อมูลต่างกัน ระบบไม่เขียนทับ กรุณาสำรอง JSON ทั้งสองเครื่อง','Conflicting project versions found; no overwrite. Back up both devices.'):tr('มีแฟ้มจากสำรองชุดล่าสุดครบแล้ว','All projects in the latest backup are present.'));return false;}
  if(!automatic&&!window.confirm(tr('พบ '+result.recovered.length+' แฟ้มที่ยังไม่มีในเครื่อง เพิ่มจากไฟล์สำรองวันที่ '+backup.date.slice(0,10)+' โดยไม่ทับแฟ้มเดิมหรือไม่?','Recover '+result.recovered.length+' missing projects from '+backup.date.slice(0,10)+' without overwriting existing projects?')))return false;
  check(op);if(!safeRestoreRef.current())return false;
  flushSync(()=>setApplyingRestore(true));
  try{
   check(op);if(!safeRestoreRef.current())return false;
   const existingMarker=workspaceStorage.getItem(MARK)||'null';
   await restoreSyncRecords(result.records,current,existingMarker);
   if(active.current){onRestored();setMsg(tr('กู้คืน '+result.recovered.length+' แฟ้มจากสำรองแล้ว ไม่ทับแฟ้มเดิม','Recovered '+result.recovered.length+' missing projects without overwrite.')+(result.conflicts.length?' · '+tr('พบข้อมูลต่างกัน '+result.conflicts.length+' แฟ้ม','Conflicts: '+result.conflicts.length):''));}
   if(result.conflicts.length)autoHold.current=true;
   return true;
  }finally{if(active.current)setApplyingRestore(false);}
 }
 function describe(c:{projects:number;defects:number}){return tr(c.projects+' แฟ้ม · '+c.defects+' Defect',c.projects+' projects · '+c.defects+' defects');}
 function showTime(value:string){return new Date(value).toLocaleString(lang==='th'?'th-TH':'en-GB');}
 async function rememberCloud(file:FileMeta,records?:Records){
  const summary=cloudInfo(file,records);if(!summary)return;
  setCloud(summary);const identity=readLink();if(identity)await saveLink({...identity,lastCloud:summary});
 }
 function uploadProgress(sent:number,total:number){const mb=(n:number)=>(n/1048576).toFixed(1);setMsg(tr('ส่ง JSON ','Uploading JSON ')+mb(sent)+' / '+mb(total)+' MB · '+Math.floor(sent/total*100)+'%');}
 async function originalReady(_token:string,source:FileMeta,_records:Records,op:AbortController,_force=false){
   check(op);return source.appProperties?.tisJson==='1'&&!!source.appProperties.hash;
  }
  async function receiveMobileEdits(token:string,remote:FileMeta,records:Records,localHash:string,op:AbortController,automatic:boolean){
  if(remote.appProperties?.tisJson!=='1')return false;
  const edit=await linkedFile(token,userId,remote.id,'edit',op.signal);check(op);if(!edit)return false;
  const baseId=edit.appProperties?.base;
  if(!baseId||!/^[A-Za-z0-9_-]+$/.test(baseId)||remote.appProperties?.hash!==localHash){autoHold.current=true;throw Error('CONFLICT');}
  const copy=baseId===remote.id?remote:await (await api(token,ROOT+'/'+encodeURIComponent(baseId)+'?fields=id,appProperties,trashed',{signal:op.signal})).json();
  const validBase=baseId===remote.id?copy.appProperties?.tisJson==='1':copy.appProperties?.tisMobile==='1'&&copy.appProperties?.source===remote.id;
   if(copy.trashed||copy.appProperties?.tisUser!==userId||!validBase)throw Error('Invalid mobile baseline');
  if(!safeRestoreRef.current()){setMsg(tr('มีงานจากมือถือ รอรับที่หน้าแฟ้มโครงการ','Mobile edits ready; return to the project list.'));return true;}
  if(!automatic&&!window.confirm(tr('พบงานจากมือถือ ต้องการรวมเข้าคอมโดยรักษารูปต้นฉบับหรือไม่?','Merge mobile work into the computer while preserving original photos?')))return true;
  setMsg(tr('กำลังรวมงานมือถือกับรูปต้นฉบับ…','Merging mobile work with originals…'));
  const base=await readSnapshot(token,userId,copy.id,op.signal);
  const changed=await readSnapshot(token,userId,edit.id,op.signal);
  if(copy.appProperties?.hash!==await hash(base.records)||edit.appProperties?.hash!==await hash(changed.records))throw Error('Mobile edit integrity check failed');
   const merged=applyMobileRecords(base.records,changed.records,records);validateDriveRecords(merged);check(op);
  if((await files(token,userId,op.signal,true))?.id!==remote.id||(await linkedFile(token,userId,remote.id,'edit',op.signal))?.id!==edit.id||!equalRecords(await readSyncRecords(),records)||!safeRestoreRef.current())throw Error('CONFLICT');
  flushSync(()=>setApplyingRestore(true));
  try{
   const full=await upload(token,userId,merged,remote.id,op.signal,uploadProgress,{kind:'full',ack:edit.id});check(op);
   await restoreSyncRecords(merged,records,JSON.stringify({id:full.id,hash:await hash(merged)}));
   if(active.current){onRestored();setLocalSummary(counts(merged));await rememberCloud(full,merged);}
   const ready=await originalReady(token,full,merged,op,true);
   setMsg(tr('รับงานจากมือถือสำเร็จ · ','Mobile edits received · ')+describe(counts(merged))+(ready?'':tr(' · ตรวจสอบ JSON ต้นฉบับอีกครั้ง',' · verify original JSON')));
  }finally{if(active.current)setApplyingRestore(false);}
  return true;
 }
 async function publishLatest(token:string,op:AbortController){
  // Canonical full revisions are now published by either device. Legacy pending edits remain recoverable.
  const records=await readSyncRecords();check(op);const c=counts(records);
  if(!c.projects)throw Error(tr('ไม่ส่งข้อมูลว่างขึ้น Drive','Cannot publish an empty workspace'));
  const remote=await files(token,userId,op.signal,true);check(op);
  const localHash=await hash(records),marker=readMarker();check(op);
  if(remote&&remote.appProperties?.tisJson==='1'&&await linkedFile(token,userId,remote.id,'edit',op.signal)){
   if(isMobileReceiver()){setMsg(tr('พบงานแก้ไขค้างจากระบบมือถือรุ่นเก่า ให้คอมรับงานเดิมก่อนเพื่อป้องกันข้อมูลสูญหาย','Pending legacy mobile edits. Merge them on the computer first to prevent data loss.'));return;}
   if(await receiveMobileEdits(token,remote,records,localHash,op,false))return;
  }
  if(remote&&remote.appProperties?.hash!==localHash&&marker?.id!==remote.id)throw Error('CONFLICT');
  if(remote?.appProperties?.tisJson==='1'&&remote.appProperties.hash===await hash(records)){
   check(op);const ready=await originalReady(token,remote,records,op,true);check(op);
   workspaceStorage.setItem(MARK,JSON.stringify({id:remote.id,hash:await hash(records)}));if(!await flushWorkspace())throw Error('Local marker save failed');
   await rememberCloud(remote,records);setCheckedAt(new Date().toISOString());
   setMsg(tr('ต้นฉบับบน Drive ตรงกับเครื่องแล้ว · ','Full JSON already matches · ')+describe(c)+(ready?tr(' · อีกเครื่องพร้อมโหลด',' · other device can load'):tr(' · ตรวจสอบ JSON ต้นฉบับอีกครั้ง',' · verify original JSON')));return;
  }
  const prior=remote?cloudInfo(remote):null;check(op);
  if(!window.confirm(tr('ส่ง JSON จากเครื่องนี้เป็นฉบับล่าสุดบน Drive: ','Publish this device as the latest Drive JSON: ')+describe(c)+(prior?'\nDrive: '+describe(prior)+' · '+showTime(prior.date):'')+'\n'+tr('ฉบับก่อนหน้าจะยังอยู่ใน Drive ไม่ลบไฟล์เดิม ยืนยันเฉพาะเมื่อเครื่องนี้มีงานล่าสุดจริง','Previous versions are retained. Confirm only if this device has the intended latest work.')))return;
  check(op);if((await files(token,userId,op.signal,true))?.id!==remote?.id)throw Error('CONFLICT');
  if(remote&&await linkedFile(token,userId,remote.id,'edit',op.signal))throw Error('CONFLICT');
  const current=await readSyncRecords();if(!equalRecords(current,records))throw Error(tr('งานเปลี่ยนระหว่างยืนยัน กรุณากดส่งอีกครั้ง','Work changed during confirmation; publish again.'));
  check(op);setMsg(tr('กำลังส่ง JSON ฉบับล่าสุด…','Uploading latest JSON…'));
  const file=await upload(token,userId,records,remote?.id||'',op.signal,uploadProgress);check(op);
  workspaceStorage.setItem(MARK,JSON.stringify({id:file.id,hash:await hash(records)}));if(!await flushWorkspace())throw Error('Local marker save failed');
  await rememberCloud(file,records);check(op);
  const identity=readLink();if(identity)await saveLink({...identity,lastSync:new Date().toISOString()});
  const ready=await originalReady(token,file,records,op,true);check(op);
  setCheckedAt(new Date().toISOString());setMsg(tr('ส่ง JSON ล่าสุดสำเร็จ · ','Latest JSON uploaded · ')+describe(c)+' · '+showTime(file.createdTime!)+(ready?tr(' · อีกเครื่องพร้อมโหลด',' · other device can load'):tr(' · ตรวจสอบ JSON ต้นฉบับอีกครั้ง',' · verify original JSON')));
 }
 async function sync(downloadOnly:boolean,token:string,op:AbortController,automatic=false){
  // Both devices use the same authoritative full revision and sync path.
  setMsg(tr('กำลังตรวจสอบข้อมูลซิงค์…','Checking sync data…'));
  {
   const records=await readSyncRecords(),localHash=await hash(records);check(op);
   const localCount=counts(records).projects;
   const empty=localCount===0&&!Object.keys(records).some(k=>k.startsWith('tis_report_book_v1_'));
   let marker:Marker|null=null;try{marker=JSON.parse(workspaceStorage.getItem(MARK)||'null');}catch{}
   if(downloadOnly)phase('ค้นหาไฟล์ / Locate revision');
   setMsg(tr('กำลังค้นหา JSON ล่าสุดบน Drive…','Finding latest JSON on Drive…'));
   const readOptions=(message:string,allowMissing=false)=>({
    signal:op.signal,allowMissing,
    wait:(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms)),
    onRetry:()=>{check(op);setMsg(message);}
   });
   const remote=downloadOnly?await retryReadStage(()=>files(token,userId,op.signal,true),readOptions(tr('กำลังค้นหา JSON ล่าสุดอีกครั้งโดยอัตโนมัติ…','Automatically checking for the latest JSON again…'),true)):await files(token,userId,op.signal,downloadOnly);
   check(op);setCheckedAt(new Date().toISOString());
   if(remote){setCloud(cloudInfo(remote));}else setCloud(null);
   async function finish(confirmed:Records,message:string){
    if(!active.current||operation.current!==op)return;
    const identity=readLink();if(!identity)throw Error('Missing Google account link');
    await saveLink({...identity,lastSync:new Date().toISOString()});
    if(op.signal.aborted){cancelled(op);return;}
    setMsg(message+' · '+describe(counts(confirmed)));
   }
   if(!remote){
    if(downloadOnly){await browseBackups(token,op,true);return;}
    // Recover the latest verified visible backup on an empty device before any initial upload.
    if(empty&&await recoverBackup(token,op,automatic))return;
    if(downloadOnly||empty){setMsg(tr('ไม่พบแฟ้มงานบน Google Drive ของบัญชีนี้ กรุณาตรวจสอบว่าเลือกบัญชี Google และบัญชีโปรแกรมเดียวกับเครื่องที่ส่งข้อมูลแล้ว ระบบไม่ได้ส่งข้อมูลว่างขึ้นไป','No cloud workspace found. Check that both the Google and app accounts match the device that uploaded the work. No empty workspace was uploaded.'));return;}
    if(marker)throw Error('CONFLICT');
    if(automatic){setMsg(tr('ยังไม่ได้ส่งข้อมูลครั้งแรก กรุณากดซิงค์ด้วยตนเองหนึ่งครั้ง','First upload requires one manual sync.'));return;}
    if(!window.confirm(tr('ส่งแฟ้มงาน รูปภาพ แปลน และรายงานของบัญชีนี้ไปยัง Google Drive ที่เพิ่งเลือกหรือไม่?','Send this account’s projects, photos, plans and reports to the selected Google Drive?')))return;
    check(op);const file=await upload(token,userId,records,'',op.signal,uploadProgress),id=file.id;
    if(!active.current)return;
    check(op);workspaceStorage.setItem(MARK,JSON.stringify({id,hash:localHash}));if(!await flushWorkspace())throw Error('Local marker save failed');
    await rememberCloud(file,records);
    await originalReady(token,file,records,op,true);await finish(records,tr('ส่งข้อมูลครั้งแรกสำเร็จ','First upload completed'));return;
   }
   if(remote.appProperties?.tisJson==='1'&&await linkedFile(token,userId,remote.id,'edit',op.signal)){
    if(isMobileReceiver()){setMsg(tr('พบงานแก้ไขค้างจากระบบมือถือรุ่นเก่า ให้คอมรับงานเดิมก่อน','Pending legacy mobile edits. Merge on the computer first.'));return;}
    if(await receiveMobileEdits(token,remote,records,localHash,op,automatic))return;
   }
   const known=cloudInfo(remote),localCounts=counts(records);
   if(remote.appProperties?.tisJson==='1'&&remote.appProperties?.tisUser===userId&&remote.appProperties.hash===localHash&&known&&known.projects===localCounts.projects&&known.defects===localCounts.defects){
    check(op);
    if(!equalRecords(await readSyncRecords(),records))throw Error('CONFLICT');
    workspaceStorage.setItem(MARK,JSON.stringify({id:remote.id,hash:localHash}));if(!await flushWorkspace())throw Error('Local marker save failed');
    setLocalSummary(localCounts);await rememberCloud(remote,records);await finish(records,tr('ข้อมูลตรงกับ JSON ล่าสุดแล้ว ไม่ต้องดาวน์โหลดซ้ำ','Already matches latest JSON; no repeat download'));if(downloadOnly){phase('done');clearIntent();}return;
   }
   if(marker?.id===remote.id&&marker.hash===localHash&&!downloadOnly){await rememberCloud(remote,records);const ready=await originalReady(token,remote,records,op);await finish(records,ready?tr('ข้อมูลตรงกันแล้ว · อีกเครื่องพร้อมโหลด','Already synchronized · other device can load'):tr('ข้อมูลตรงกันแล้ว · ตรวจสอบ JSON ต้นฉบับอีกครั้ง','Already synchronized · verify original JSON'));return;}
   if(marker?.id===remote.id&&!downloadOnly){
    if(empty)throw Error(tr('ไม่ส่งข้อมูลว่างขึ้น Drive','Cannot publish an empty workspace'));
    if(!automatic&&!window.confirm(tr('ส่งงานที่แก้ไขล่าสุดไปยัง Google Drive หรือไม่?','Upload your latest saved changes?')))return;
    if((await files(token,userId,op.signal))?.id!==remote.id)throw Error('CONFLICT');check(op);
    if(await linkedFile(token,userId,remote.id,'edit',op.signal))throw Error('CONFLICT');
    check(op);const file=await upload(token,userId,records,remote.id,op.signal,uploadProgress),id=file.id;
    if(!active.current)return;
    check(op);workspaceStorage.setItem(MARK,JSON.stringify({id,hash:localHash}));if(!await flushWorkspace())throw Error('Local marker save failed');
    await rememberCloud(file,records);
    await originalReady(token,file,records,op,true);await finish(records,tr('อัปโหลดข้อมูลล่าสุดแล้ว','Latest saved work uploaded'));return;
   }
   if(automatic&&!safeRestoreRef.current()){
    setMsg(tr('มีข้อมูลใหม่บน Drive จะรับเมื่อกลับหน้าแฟ้มโครงการ','New Drive data is available. Return to the project list to receive it.'));
    return;
   }
   if(downloadOnly)phase('ดาวน์โหลด / Download');
   setMsg(tr('กำลังดาวน์โหลด JSON จาก Drive…','Downloading JSON from Drive…'));
   const downloadProgress=(received:number,total:number)=>{if(active.current&&!op.signal.aborted)setMsg(tr('ดาวน์โหลด JSON ','Downloading JSON ')+(received/1048576).toFixed(1)+' MB'+(total?' / '+(total/1048576).toFixed(1)+' MB':''));};
   const identity=readLink(),size=Number(remote.size),summary=cloudInfo(remote);
   let stage:Awaited<ReturnType<typeof openDriveStage>>=null;
   if(downloadOnly&&identity&&summary&&remote.appProperties?.tisJson==='1'&&remote.appProperties.tisUser===userId&&/^[a-f0-9]{64}$/i.test(remote.appProperties.hash||'')&&Number.isSafeInteger(size)&&size>driveRangeBytes){
    const meta:PendingDriveStage={id:remote.id,hash:remote.appProperties.hash,size,date:summary.date,projects:summary.projects,defects:summary.defects,baseHash:localHash,started:Date.now(),empty};
    try{stage=await openDriveStage(userId,identity.id,meta);}catch{}
   }
   const readData=()=>remote.appProperties?.tisJson==='1'?readOriginalStream(token,userId,remote,op.signal,downloadProgress,()=>{if(downloadOnly)phase('ตรวจสอบ / Verify');setMsg(tr('กำลังตรวจสอบไฟล์ JSON…','Verifying JSON…'));},stage?.ranges):readSnapshot(token,userId,remote.id,op.signal,downloadProgress);
   const data=await (async()=>{try{return downloadOnly?await retryReadStage(readData,readOptions(tr('การรับ JSON สะดุด ระบบกำลังลองอ่านใหม่ให้อัตโนมัติ…','JSON read interrupted; automatically retrying…'))):await readData();}finally{stage?.close();}})();
   setMsg(tr('กำลังตรวจสอบไฟล์ JSON…','Verifying JSON…'));
   if(data.format!=='TIS_DRIVE_V1'||data.userId!==userId||!data.records||typeof data.records!=='object')throw Error('Invalid snapshot');
   const remoteHash=await hash(data.records);check(op);
   if(remote.appProperties?.tisJson==='1'){
    const expected=cloudInfo(remote),actual=counts(data.records);
    if(remote.appProperties.hash!==remoteHash||!expected||expected.projects!==actual.projects||expected.defects!==actual.defects)throw Error('Original JSON hash or counts mismatch');
   }
   // Cloud metadata is already shown; persist the link after the restore, not while holding the large snapshot.
   if(remoteHash===localHash){workspaceStorage.setItem(MARK,JSON.stringify({id:remote.id,hash:localHash}));if(!await flushWorkspace())throw Error('Local marker save failed');await originalReady(token,remote,records,op,downloadOnly);await finish(records,tr('ข้อมูลตรงกันแล้ว','Already synchronized'));return;}
   if(downloadOnly&&!empty&&(!marker||marker.hash!==localHash)&&!(marker?.sentId&&remote.appProperties?.mobileAck===marker.sentId&&marker.sentHash===localHash))throw Error('CONFLICT');
   const remoteCount=counts(data.records).projects;
   let incoming=data.records;
   if(!downloadOnly&&!empty&&(!marker||marker.hash!==localHash)){
    let base:Records|null=null;
    if(marker?.id&&marker.id!==remote.id){
     try{const ancestor=await readSnapshot(token,userId,marker.id,op.signal); if(ancestor.format==='TIS_DRIVE_V1'&&ancestor.userId===userId&&await hash(ancestor.records)===marker.hash)base=validateDriveRecords(ancestor.records);}catch(e){check(op);}
    }
    const merged=mergeDriveRecords(records,data.records,base);
    if(merged.conflicts.length){autoHold.current=true;setMsg(tr('พบข้อมูลแก้ไขต่างกันในแฟ้ม: ','Conflicting edits in: ')+merged.conflicts.slice(0,5).join(', ')+tr(' — ไม่เขียนทับ กรุณาสำรอง JSON ทั้งสองเครื่อง',' — no overwrite. Back up both devices.'));return;}
    incoming=merged.records;
   }
   if(marker?.mobile&&marker.hash!==localHash&&!(marker.sentId&&remote.appProperties?.mobileAck===marker.sentId&&marker.sentHash===localHash))throw Error('CONFLICT');
   if(!remoteCount&&localCount){setMsg(tr('แฟ้มบน Drive ว่าง แต่เครื่องนี้มีงาน ระบบไม่โหลดทับ','Cloud workspace is empty but this device has work. Restore stopped.'));return;}
   if(!safeRestoreRef.current()){setMsg(tr('มีข้อมูลใหม่บน Drive '+remoteCount+' แฟ้ม จะรับเมื่อกลับหน้าแฟ้มโครงการ','New cloud data: '+remoteCount+' projects. Download deferred until the project list is idle.'));return;}
   if(!automatic&&!empty&&!window.confirm(tr('ข้อมูลในเครื่อง: ','Local: ')+describe(counts(records))+'\nDrive: '+describe(counts(data.records))+' · '+(remote.createdTime?showTime(remote.createdTime):tr('ไม่ทราบเวลาไฟล์','Unknown file time'))+'\n'+tr(downloadOnly?'ใช้ JSON ล่าสุดบน Drive แทนข้อมูลในเครื่องหรือไม่? ระบบเก็บข้อมูลก่อนโหลดไว้ในเครื่อง':'รับและรวมข้อมูลจาก Drive หรือไม่? ระบบเก็บข้อมูลก่อนโหลดไว้ในเครื่อง',downloadOnly?'Replace local data with latest Drive JSON? The previous local snapshot is retained.':'Receive and merge Drive data? The previous local snapshot is retained.')))return;
   if((await files(token,userId,op.signal,downloadOnly))?.id!==remote.id)throw Error('CONFLICT');check(op);
   if(!active.current)return;
   check(op);if(!safeRestoreRef.current()){setMsg(tr('พบข้อมูลใหม่บน Drive กรุณากลับหน้าแฟ้มโครงการแล้วกดซิงค์อีกครั้ง','New cloud data found. Return to the project list and sync again.'));return;}
   // Only the local replacement transaction needs to block edits. Uploads and remote checks remain non-modal.
   flushSync(()=>setApplyingRestore(true));
   try{
    check(op);if(!safeRestoreRef.current())throw Error(tr('กรุณากลับหน้าแฟ้มโครงการก่อนโหลดข้อมูล','Return to the project list before restoring.'));
    if(downloadOnly)phase('บันทึกลงเครื่อง / Local commit');
    setMsg(tr('กำลังบันทึก JSON ลงเครื่อง…','Saving JSON locally…'));
    await restoreSyncRecords(incoming,records,JSON.stringify({id:remote.id,hash:remoteHash}));
    const stored=await readSyncRecords();if(!equalRecords(stored,incoming))throw Error(tr('ตรวจสอบข้อมูลหลังบันทึกไม่ตรงกัน','Local restore verification failed'));
    if(equalRecords(stored,data.records)){digestCache.set(stored,Promise.resolve(remoteHash));countCache.set(stored,counts(data.records));}
    setLocalSummary(counts(stored));
    if(active.current){if(downloadOnly)phase('เปิดหน้าแฟ้ม / Open projects');onRestored();await rememberCloud(remote);await finish(incoming,tr(downloadOnly?'โหลด JSON ล่าสุดสำเร็จ':'รับและรวมข้อมูลจาก Drive สำเร็จ',downloadOnly?'Latest JSON loaded':'Drive data received and merged'));if(downloadOnly){phase('done');clearIntent();const identity=readLink();if(identity)try{const done=await openDriveStage(userId,identity.id);if(done){try{if(done.meta.id===remote.id)await done.discard();}finally{done.close();}}}catch{}}}
   }finally{if(active.current)setApplyingRestore(false);}
  }
 }
 async function toggleAuto(){
  if(!link||busy)return;
  const next=!auto;
  try{
   workspaceStorage.setItem(AUTO,next?'1':'0');
   if(!await flushWorkspace())throw Error('Local settings save failed');
   autoHold.current=false;setAuto(next);
   setMsg(next?tr('เปิดซิงค์อัตโนมัติแล้ว เมื่อบันทึกงานและเปิดเว็บอยู่','Auto sync enabled while the app is open.'):tr('ปิดซิงค์อัตโนมัติแล้ว ยังบันทึกลงเครื่องตามปกติ','Auto sync disabled. Local saving continues.'));
  }catch(e){setMsg(String(e));}
 }
 useEffect(()=>{
  if(!auto||!link||paused||recoveryOpen)return;
  let disposed=false;let timer:number|undefined;
  const run=()=>{
   if(disposed||autoHold.current||operation.current||document.visibilityState!=='visible'||!navigator.onLine)return;
   const access=validToken(userId);
   if(!access){setMsg(tr('สิทธิ์ Google หมดอายุ · เปิด Drive แล้วกดยืนยัน Google หรือส่ง/โหลด JSON','Google authorization expired. Open Drive and authorize or send/load JSON.'));return;}
   const op=new AbortController();operation.current=op;setBusy(true);setAutoRunning(true);setCancelling(false);
   void sync(false,access,op,true).catch(e=>handleError(e,op)).finally(()=>end(op));
  };
  const schedule=()=>{if(timer!==undefined)window.clearTimeout(timer);timer=window.setTimeout(run,4000);};
  const focus=()=>{if(document.visibilityState==='visible')schedule();};
  window.addEventListener('tis-workspace-sync-change',schedule);
  window.addEventListener('online',schedule);
  window.addEventListener('focus',schedule);
  document.addEventListener('visibilitychange',focus);
  const poll=window.setInterval(run,20000);
  schedule();
  return()=>{disposed=true;if(timer!==undefined)window.clearTimeout(timer);window.clearInterval(poll);window.removeEventListener('tis-workspace-sync-change',schedule);window.removeEventListener('online',schedule);window.removeEventListener('focus',schedule);document.removeEventListener('visibilitychange',focus);};
 },[auto,link?.id,paused,userId,lang,recoveryOpen]);
 const switchControl=<button type="button" role="switch" aria-checked={auto} disabled={!link||busy} onClick={()=>void toggleAuto()} className="flex items-center gap-2 text-sm font-semibold disabled:opacity-50"><span className={'inline-flex w-11 h-6 rounded-full p-0.5 transition-colors '+(auto?'bg-emerald-600 justify-end':'bg-slate-400 justify-start')}><span className="w-5 h-5 bg-white rounded-full shadow"/></span>{tr('ซิงค์อัตโนมัติ','Auto sync')} · {auto?tr('เปิด','On'):tr('ปิด','Off')}</button>;
 const match=msg.match(/(\d+)\s*\/\s*(\d+)\s*$/);
 const progress=match&&Number(match[2])>0?{done:Math.min(Number(match[1]),Number(match[2])),total:Number(match[2])}:null;
 if(!visible)return <>{(busy||auto||msg)&&<div className="bg-slate-50 border-b border-slate-200 px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
  <span className="font-semibold text-emerald-800 flex items-center gap-2">{busy&&<span aria-hidden="true" className="w-3.5 h-3.5 rounded-full border-2 border-current border-r-transparent animate-spin"/>}{busy?(cancelling?tr('กำลังยกเลิก Google Drive…','Cancelling Google Drive…'):autoRunning?tr('กำลังซิงค์อัตโนมัติ…','Auto syncing…'):tr('Google Drive กำลังทำงาน…','Google Drive working…')):auto?tr('ซิงค์อัตโนมัติ: เปิด','Auto sync: On'):tr('Google Drive','Google Drive')}</span>
  <span role="status" aria-live="polite" className="flex-1 min-w-[140px] text-slate-600 break-words">{msg||(busy?tr('กำลังดำเนินการ…','Working…'):tr('รอตรวจสอบข้อมูล','Waiting to check workspace'))}</span>
  {busy&&progress&&<progress aria-label={tr('ความคืบหน้าการส่งไฟล์','File export progress')} value={progress.done} max={progress.total} className="w-24 sm:w-36 h-2 accent-emerald-600"/>}
  {busy&&<button type="button" disabled={cancelling||applyingRestore} onClick={cancel} className="rounded-md border border-red-400 px-2 py-1 text-red-700 font-semibold disabled:opacity-50">{tr('ยกเลิก','Cancel')}</button>}
  <button type="button" onClick={onOpen} className="rounded-md border border-blue-300 px-2 py-1 text-blue-800 font-semibold">{tr('ดูรายละเอียด','View details')}</button>
 </div>}
 {applyingRestore&&<div role="status" aria-live="polite" className="fixed inset-0 z-[9999] bg-slate-900/60 flex items-center justify-center p-4"><div className="rounded-xl bg-white text-slate-900 p-5 font-semibold">{tr('กำลังบันทึกข้อมูลที่รับจาก Drive ลงเครื่อง กรุณารอให้เสร็จก่อนแก้ไขแฟ้ม','Applying restored Drive data. Editing will resume when complete.')}</div></div>}
 </>;
 return <div className="fixed inset-0 z-[80] bg-slate-900/60 flex items-center justify-center p-4"><section role="dialog" aria-modal="true" className="bg-white rounded-2xl p-5 max-w-lg w-full max-h-[90vh] overflow-auto space-y-4">
 <div className="sticky top-0 z-10 -mx-1 bg-white px-1 pb-2 space-y-2"><div className="flex justify-between items-center"><h2 className="font-bold text-slate-900">{tr('Google Drive · สำรองข้อมูล','Google Drive · Backup')}</h2><button type="button" disabled={applyingRestore} onClick={()=>{if(!busy){setRecoveryOpen(false);setAdvanced(false);}onClose();}} className="border border-slate-300 rounded px-3 py-1 text-slate-800 font-semibold disabled:opacity-50">{busy?tr('ซ่อนหน้าต่าง','Minimize'):tr('ปิด','Close')}</button></div>
 {msg&&<div role="status" aria-live="polite" className="rounded-lg border border-slate-300 bg-slate-50 p-2 text-sm text-slate-900 break-words">{busy&&<span className="inline-block mr-2 w-3 h-3 rounded-full border-2 border-current border-r-transparent animate-spin"/>}{msg}</div>}
 {busy&&!applyingRestore&&<button type="button" disabled={cancelling} onClick={cancel} className="text-sm font-semibold text-red-700 underline">{tr('ยกเลิกการดำเนินการ','Cancel operation')}</button>}
 </div>
 <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-sm">
 {link?<><div className="font-semibold break-all">{link.email}</div><div className={'text-xs font-semibold '+(validToken(userId)?'text-emerald-700':'text-amber-700')}>{validToken(userId)?tr('Google พร้อมใช้งาน','Google authorized'):tr('จดจำบัญชีแล้ว แต่ต้องยืนยันสิทธิ์ Google','Account remembered; Google authorization required')}</div></>:<div className="text-xs">{tr('ยังไม่ได้เชื่อม Google Drive','Google Drive not connected')}</div>}
 {(!link||!validToken(userId))&&<button type="button" disabled={!ready||busy||configBusy} onClick={()=>connect('connect',!link)} className="rounded-lg bg-blue-700 text-white px-3 py-2 text-sm font-semibold disabled:opacity-50">{tr('ยืนยัน Google','Authorize Google')}</button>}
 {isAdmin&&<details className="mt-2 text-xs border border-slate-300 rounded p-2">
  <summary className="cursor-pointer font-semibold">{tr('ตั้งค่า Google ส่วนกลาง (Admin ทำครั้งเดียว)','Shared Google setup (admin, one time)')}</summary>
  <p className="mt-2">{tr('เลือกไฟล์ OAuth Client แบบ Desktop app จาก Google Cloud โปรเจกต์เดิม ไม่ใช่ JSON แฟ้มงานหรือ service account หลังบันทึก ทุกเครื่อง Windows ที่มี License จะรับการตั้งค่าเอง','Select the Desktop app OAuth client JSON from the original Google Cloud project, not a project backup or service account. Licensed Windows clients receive the configuration automatically.')}</p>
  <div className="mt-2 rounded border border-slate-200 bg-white p-2 space-y-1">
   <p role="status" aria-live="polite" className={'font-semibold '+(desktopSetup==='configured'?'text-emerald-700':desktopSetup==='checking'?'text-slate-600':'text-amber-700')}>
    {desktopSetup==='configured'?tr('บันทึก OAuth ส่วนกลางแล้ว — ยังต้องทดสอบยืนยัน Google บน Windows','Shared OAuth configuration saved — Windows authorization test still required'):desktopSetup==='missing'?tr('ยังไม่ได้ตั้งค่า OAuth Desktop ส่วนกลาง','Shared Desktop OAuth is not configured'):desktopSetup==='checking'?tr('กำลังตรวจสอบการตั้งค่าส่วนกลาง…','Checking shared configuration…'):tr('ตรวจสอบการตั้งค่าไม่ได้ กรุณาตรวจสิทธิ์และอินเทอร์เน็ต','Cannot check configuration. Check license and connection.')}
   </p>
   <button type="button" disabled={busy||configBusy||desktopSetup==='checking'} onClick={()=>setDesktopSetupAttempt(n=>n+1)} className="text-blue-700 underline disabled:opacity-50">{tr('ตรวจสอบสถานะอีกครั้ง','Check status again')}</button>
  </div>
  <ol className="mt-2 list-decimal pl-5 space-y-1">
   <li>{tr('เปิด Google Cloud Console ด้วยบัญชีเจ้าของโปรเจกต์เดิม หมายเลข 386487455938','Open Google Cloud Console using the owner account for the original project number 386487455938.')}{!hasNativeDriveBridge()&&<> · <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener noreferrer" className="text-blue-700 underline">{tr('เปิดหน้าตั้งค่า','Open credentials')}</a></>}</li>
   <li>{tr('สร้าง OAuth client ID เลือก Desktop app ตั้งชื่อ ProElite Inspection Windows','Create an OAuth client ID, choose Desktop app, name it ProElite Inspection Windows.')}</li>
   <li>{tr('ดาวน์โหลด JSON แล้วเลือกไฟล์ด้านล่างครั้งเดียวจากบัญชี Admin','Download the JSON and select it below once using the admin account.')}</li>
   <li>{tr('เปิดตัวติดตั้ง Windows รุ่นล่าสุด กดยืนยัน Google แล้วทดสอบอ่านข้อมูลเดิมก่อนส่งงานขึ้น Drive','Open the latest Windows installer, authorize Google, and verify existing backups before uploading work.')}</li>
  </ol>
  {hasNativeDriveBridge()&&<p className="mt-1 text-slate-600">{tr('การตั้งค่า Google Cloud สำหรับ Admin ทำผ่านเว็บเบราว์เซอร์ปกติเท่านั้น ไม่ต้องทำบนเครื่องผู้ซื้อ','Admin Cloud setup is performed in a normal browser; buyers do not need to do this.')}</p>}
  <label className="block mt-2 font-semibold">{tr('เลือกไฟล์ OAuth Desktop JSON','Choose Desktop OAuth JSON')}<input type="file" accept=".json,application/json" disabled={busy||configBusy} className="block w-full mt-1" onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value='';if(f)void configureDesktop(f);}}/></label>
  {configBusy&&<p role="status">{tr('กำลังบันทึกการตั้งค่า…','Saving configuration…')}</p>}{configNotice&&<p role="status" className="mt-2">{configNotice}</p>}
 </details>}
 </div>
 <div className="grid grid-cols-2 gap-2 text-sm">
  <div className="rounded-lg border border-slate-200 p-3"><strong>{tr('ในเครื่องนี้','This device')}</strong><div className="mt-1 font-bold">{localSummary?describe(localSummary):'—'}</div></div>
  <div className="rounded-lg border border-slate-200 p-3"><strong>Google Drive</strong><div className="mt-1 font-bold text-emerald-700">{cloud?describe(cloud):'—'}</div>{cloud&&<div className="mt-1 text-xs text-slate-500">{showTime(cloud.date)}{!checkedAt&&(' · '+tr('ข้อมูลครั้งก่อน','Last known'))}</div>}</div>
 </div>
 <p className="text-xs text-slate-600">{tr('คอมและมือถือใช้ JSON ล่าสุดชุดเดียวกันบน Drive ส่งจากเครื่องที่มีงานล่าสุดแล้วโหลดบนอีกเครื่อง ไม่ต้องสร้างไฟล์ฉบับมือถือหรือไฟล์ดัชนีเอง','Computer and mobile use the same latest Drive JSON. Send from the device with the latest saved work, then load on the other device. No separate mobile copy or manual index.')}</p>
 <button data-tour="drive-json-send" disabled={!ready||busy} onClick={()=>connect('publish')} className="w-full rounded-lg bg-emerald-700 text-white p-3 font-bold disabled:opacity-50">{tr('ส่ง JSON ล่าสุดขึ้น Drive','Send latest JSON to Drive')}</button>
 <button data-tour="drive-json-load" disabled={!ready||busy} onClick={()=>connect('download')} className="w-full rounded-lg bg-blue-700 text-white p-3 font-bold disabled:opacity-50">{tr('โหลด JSON ล่าสุดจาก Drive','Load latest JSON from Drive')}</button>
  <div className="rounded-lg border border-slate-200 p-3 space-y-1">{switchControl}<p className="text-xs text-slate-500">{tr('ตรวจทุก 20 วินาทีเมื่อเปิดเว็บและ Google พร้อมใช้งาน ไม่เขียนทับงานที่ขัดแย้งกัน','Checks every 20 seconds while open and authorized; conflicting work is not overwritten.')}</p></div>
 <details open={advanced||recoveryOpen} onToggle={e=>{setAdvanced(e.currentTarget.open);if(!e.currentTarget.open&&!busy)setRecoveryOpen(false);}} className="border-t border-slate-200 pt-3 space-y-3">
 <summary className="cursor-pointer text-sm font-semibold text-slate-700">{tr('เพิ่มเติม · กู้คืน / ตั้งค่า','More · Recovery / settings')}</summary>
 {checkedAt&&<p className="text-xs text-slate-500">{tr('ตรวจ Drive ล่าสุด: ','Last checked: ')}{showTime(checkedAt)}</p>}
 {cloud&&!cloud.legacy&&<a href={'https://drive.google.com/open?id='+encodeURIComponent(cloud.id)} target="_blank" rel="noopener noreferrer" className="block text-xs text-blue-700 underline">{tr('เปิดไฟล์ JSON บน Drive','Open JSON on Drive')}</a>}
 <button disabled={!ready||busy||!link} onClick={()=>connect('sync')} className="w-full rounded border border-emerald-600 text-emerald-700 p-2 text-sm disabled:opacity-50">{tr('ตรวจและรวมข้อมูล','Check and merge')}</button>
 <button disabled={!ready||busy||!link} onClick={()=>connect('recover')} className="w-full rounded border border-slate-300 p-2 text-sm disabled:opacity-50">{tr('กู้คืนแฟ้มที่ขาด','Recover missing projects')}</button>
 <button data-tour="drive-recover" disabled={!ready||busy||!link} onClick={()=>connect('browse')} className="w-full rounded border border-indigo-500 text-indigo-700 p-2 text-sm disabled:opacity-50">{tr('เลือก JSON สำรองย้อนหลัง','Choose previous JSON backup')}</button>
 {recoveryOpen&&<section className="rounded-xl border border-indigo-300 p-3 space-y-3">
  <div className="flex justify-between items-center gap-2"><strong>{tr('เลือกฉบับสำรอง','Select backup version')}</strong><button type="button" disabled={busy} onClick={()=>{setRecoveryOpen(false);setRecoveryData(null);setPreview([]);}} className="text-xs underline">{tr('ปิดรายการ','Close list')}</button></div>
  <p className="text-xs text-slate-600">{tr('เลือก TIS FullBackup JSON หรือ Workspace เพื่อกู้แฟ้มพร้อมข้อมูลรายงาน หรือเลือกไฟล์ข้อมูลโครงการแยก หากฉบับล่าสุดไม่ใช่ที่ต้องการให้ลองฉบับก่อนหน้า','Choose TIS FullBackup JSON or Workspace for projects with report settings, or a single project backup. If the latest is not correct, inspect earlier versions.')}</p>
  <div className="max-h-48 overflow-y-auto space-y-1">{sources.map(source=><button key={source.id} disabled={busy} type="button" onClick={()=>void inspectBackup(source)} className={'block w-full text-left rounded-lg border p-2 text-xs '+(selectedSource?.id===source.id?'border-indigo-500 bg-indigo-50':'border-slate-200')}><strong>{source.kind==='json'?'TIS FullBackup JSON':source.kind==='workspace'?'Workspace':tr('ข้อมูลโครงการ','Project data')}</strong> · {new Date(source.date).toLocaleString(lang==='th'?'th-TH':'en-GB')}<br/>{source.name}</button>)}</div>
  {recoveryData&&<><div className="rounded-lg bg-slate-50 p-2 text-xs">{selectedSource?.kind==='project'?tr('ไฟล์โครงการแยก: กู้เป็นแฟ้มใหม่เท่านั้น ไม่รวมข้อมูลเล่มรายงานแยก','Single project file: restore as a separate copy only; separate report settings are not included.'):tr('เลือกวิธีกู้คืนเมื่อมีแฟ้มรหัสเดียวกัน','Choose how to restore a matching project ID')}{selectedSource?.kind!=='project'&&<select value={restoreMode} onChange={e=>setRestoreMode(e.target.value==='replace'?'replace':'copy')} disabled={busy} className="block w-full mt-2 border rounded p-2"><option value="copy">{tr('เก็บทั้งสองฉบับ (แนะนำ)','Keep both versions (recommended)')}</option><option value="replace">{tr('แทนที่แฟ้มเดิมหลังยืนยัน','Replace existing after confirmation')}</option></select>}</div>
  {preview.map(item=><div key={item.id} className="rounded-lg border border-slate-200 p-3 space-y-2"><strong className="text-sm break-words">{item.name}</strong><div className="grid grid-cols-2 gap-2 text-xs"><div>{tr('ในเครื่อง','Local')}: {item.localCount===null?tr('ยังไม่มี','Missing'):item.localCount} {tr('ข้อ','defects')}</div><div className="font-bold text-emerald-700">Drive: {item.cloudCount} {tr('ข้อ','defects')}</div></div><button type="button" disabled={busy||item.identical} onClick={()=>void restoreProject(item.id)} className="w-full rounded bg-emerald-700 text-white p-2 text-sm disabled:opacity-50">{item.identical?tr('ข้อมูลตรงกันแล้ว','Already identical'):tr('กู้คืนแฟ้มนี้','Restore this project')}</button></div>)}</>}
 </section>}
 <h3 className="font-semibold text-sm border-t pt-3">{tr('2. ส่งไฟล์ไปยัง Google Drive','2. Export files to Google Drive')}</h3>
 <button disabled={!ready||busy||!link} onClick={()=>connect('export')} className="w-full rounded bg-blue-800 text-white p-3 disabled:opacity-50">{tr('ส่งไฟล์ไปยัง Google Drive','Export files to Google Drive')}</button>
 {link?.lastExport&&<p className="text-xs text-slate-500">{tr('ส่งไฟล์ล่าสุด: ','Last export: ')}{new Date(link.lastExport).toLocaleString(lang==='th'?'th-TH':'en-GB')}</p>}

 {link?.folder&&/^[A-Za-z0-9_-]+$/.test(link.folder)&&<a className="block text-center rounded border border-slate-300 p-3 font-semibold text-blue-800" href={'https://drive.google.com/drive/folders/'+link.folder} target="_blank" rel="noopener noreferrer">{tr('เปิดโฟลเดอร์ Google Drive','Open Google Drive folder')}</a>}
 {link&&<div className="flex justify-between gap-2"><button disabled={!ready||busy} onClick={()=>connect('connect',false)} className="text-xs underline">{tr('ยืนยันสิทธิ์อีกครั้ง','Renew authorization')}</button><button disabled={busy} onClick={async()=>{if(!window.confirm(tr('ยกเลิกการจดจำบัญชีบนเครื่องนี้? ไฟล์ Drive และแฟ้มงานจะไม่ถูกลบ','Forget this Google account on this device? No Drive or local files will be deleted.')))return;clearDriveSession();setToken('');try{workspaceStorage.removeItem(LINK);workspaceStorage.setItem(AUTO,'0');if(!await flushWorkspace())throw Error('Local save failed');setLink(null);setCloud(null);setCheckedAt('');setAuto(false);setMsg(tr('ยกเลิกการจดจำบัญชีแล้ว','Account link forgotten'));}catch(e){setMsg(String(e));}}} className="text-xs text-red-700 underline">{tr('ยกเลิกการเชื่อมต่อ','Disconnect')}</button></div>}
 </details>
 {busy&&!applyingRestore&&<p className="text-xs text-slate-600">{tr('กดซ่อนหน้าต่างเพื่อทำงานอื่นต่อได้ โดยงานจะทำต่อขณะเปิดเว็บนี้ไว้','Minimize to continue other work. Keep this app open until the operation finishes.')}</p>}

 </section></div>;
}
