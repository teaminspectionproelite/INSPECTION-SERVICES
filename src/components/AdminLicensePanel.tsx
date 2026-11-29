import React,{useEffect,useRef,useState} from 'react';

type Plan='trial'|'monthly'|'yearly'|'lifetime'|'custom';
type Account={user_id:string;email:string|null;display_name:string|null;role:string;plan:Plan|null;active:boolean;expires_at:string|null;last_sign_in_at:string|null};
type Edit={display_name:string;plan:Plan;active:boolean;expires_at:string};
type Rpc=(name:string,body?:unknown)=>Promise<unknown>;
type IssuedCode={code:string;redeem_by:string;plan:Plan;duration_days:number|null};
const daysFor=(plan:Plan)=>({trial:7,monthly:30,yearly:365,lifetime:0,custom:30}[plan]);
const plans:Record<Plan,string>={trial:'ทดลองใช้ 7 วัน',monthly:'รายเดือน',yearly:'รายปี',lifetime:'ตลอดชีพ',custom:'กำหนดเอง'};
function localDate(value:string|null){if(!value)return '';const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';const p=(n:number)=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T'+p(d.getHours())+':'+p(d.getMinutes());}
function expiry(plan:Plan){if(plan==='lifetime')return '';const d=new Date();d.setDate(d.getDate()+({trial:7,monthly:30,yearly:365,custom:30,lifetime:0}[plan]));return localDate(d.toISOString());}
function initial(u:Account):Edit{const plan=u.plan||'trial';return {display_name:u.display_name||'',plan,active:!!u.active,expires_at:localDate(u.expires_at)||expiry(plan)};}
function state(u:Account){return !u.plan?'ยังไม่ได้รับสิทธิ์':!u.active?'ระงับสิทธิ์':u.expires_at&&Date.parse(u.expires_at)<=Date.now()?'หมดอายุ':'ใช้งานได้';}
type DeleteCustomer=(input:{user_id:string;confirm_email:string})=>Promise<void>;
type ResetCustomer=(input:{user_id:string;confirm_email:string;password:string;admin_password:string})=>Promise<void>;
function AccountRow({u,rpc,onSaved,onDeleted,deleteCustomer,resetCustomer}:{u:Account;rpc:Rpc;onSaved:()=>Promise<void>;onDeleted:()=>Promise<void>;deleteCustomer:DeleteCustomer;resetCustomer?:ResetCustomer}){
 const [edit,setEdit]=useState(()=>initial(u)),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{setEdit(initial(u));},[u]);
 const [issued,setIssued]=useState<IssuedCode|null>(null),[days,setDays]=useState(()=>daysFor(u.plan||'trial')),[codeMessage,setCodeMessage]=useState('');
 const readOnly=u.role==='admin';
 const [deleteOpen,setDeleteOpen]=useState(false),[confirmEmail,setConfirmEmail]=useState(''),[deleteError,setDeleteError]=useState('');
 const [resetOpen,setResetOpen]=useState(false),[newPassword,setNewPassword]=useState(''),[adminPassword,setAdminPassword]=useState(''),[resetEmail,setResetEmail]=useState(''),[resetError,setResetError]=useState(''),[resetDone,setResetDone]=useState(false),[showReset,setShowReset]=useState(false);
 function generateReset(){setNewPassword('Aa7!'+Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,'0')).join(''));}
 function closeReset(){if(busy)return;setResetOpen(false);setNewPassword('');setAdminPassword('');setResetEmail('');setResetDone(false);setShowReset(false);setResetError('');}
 function openReset(){generateReset();setAdminPassword('');setResetEmail('');setResetError('');setResetDone(false);setShowReset(false);setResetOpen(true);}
 async function submitReset(e:React.FormEvent){
  e.preventDefault();if(readOnly||busy||!resetCustomer||resetDone||!u.email)return;
  if(resetEmail.trim().toLowerCase()!==u.email.toLowerCase()){setResetError('อีเมลยืนยันไม่ตรงกับบัญชี');return;}
  if(newPassword.length<12||new TextEncoder().encode(newPassword).length>72||!/[A-Za-z]/.test(newPassword)||!/[0-9]/.test(newPassword)){setResetError('รหัสใหม่ 12 ตัวขึ้นไป มีอักษรอังกฤษและตัวเลข ไม่เกิน 72 ไบต์');return;}
  setBusy(true);setResetError('');
  try{await resetCustomer({user_id:u.user_id,confirm_email:resetEmail.trim(),password:newPassword,admin_password:adminPassword});setResetDone(true);setShowReset(false);}
  catch(e){setResetError(e instanceof Error?e.message:'ตั้งรหัสใหม่ไม่สำเร็จ');}
  finally{setAdminPassword('');setBusy(false);}
 }
 async function removeAccount(){
   if(readOnly||busy||!u.email||confirmEmail.trim().toLowerCase()!==u.email.toLowerCase())return;
   setBusy(true);setDeleteError('');
   try{await deleteCustomer({user_id:u.user_id,confirm_email:confirmEmail.trim()});setDeleteOpen(false);await onDeleted();}
   catch(e){setDeleteError(e instanceof Error?e.message:'ไม่สามารถยืนยันการลบได้ กรุณารีเฟรชรายชื่อก่อนลองใหม่');}finally{setBusy(false);}
 }
 async function issue(){
   if(readOnly||busy)return;
   if(edit.plan!=='lifetime'&&(!Number.isInteger(days)||days<1||days>3650)){setError('ระบุจำนวนวัน 1–3650 วัน');return;}
   if(!window.confirm('สร้างรหัสสำหรับ '+(u.email||u.user_id)+'? รหัสที่ยังไม่ได้ใช้ก่อนหน้านี้จะถูกยกเลิก และเมื่อเปิดใช้งานจะเปลี่ยนสิทธิ์เป็นแพ็กเกจที่เลือก'))return;
   setBusy(true);setError('');setCodeMessage('');setIssued(null);
   try{
     const data=await rpc('inspection_admin_issue_code',{p_user_id:u.user_id,p_plan:edit.plan,p_duration_days:edit.plan==='lifetime'?null:days}) as IssuedCode;
     if(!data?.code||!data.redeem_by)throw Error('ไม่พบรหัสที่สร้าง');
     setIssued(data);
   }catch(e){setError(e instanceof Error?e.message:'สร้างรหัสไม่สำเร็จ');}finally{setBusy(false);}
 }
 async function revoke(){
   if(readOnly||busy||!window.confirm('ยกเลิกรหัสลงทะเบียนที่ยังไม่ได้ใช้ของบัญชีนี้ทั้งหมดหรือไม่? สิทธิ์ที่เปิดใช้งานแล้วจะไม่ถูกเปลี่ยน'))return;
   setBusy(true);setError('');setCodeMessage('');
   try{const n=await rpc('inspection_admin_revoke_codes',{p_user_id:u.user_id});setIssued(null);setCodeMessage('ยกเลิกรหัสที่ยังไม่ใช้ '+String(n)+' รายการ');}
   catch(e){setError(e instanceof Error?e.message:'ยกเลิกรหัสไม่สำเร็จ');}finally{setBusy(false);}
 }
 const instructions=issued?[
   'TEAM INSPECTION PRO ELITE — รหัสลงทะเบียน',
   'บัญชี: '+(u.email||''),
   'รหัส: '+issued.code,
   'สิทธิ์: '+plans[issued.plan]+(issued.duration_days?' ('+issued.duration_days+' วันนับจากเปิดใช้งาน)':''),
   'ใช้รหัสก่อน: '+new Date(issued.redeem_by).toLocaleString('th-TH'),
   'เว็บไซต์: https://teaminspectionproelite.github.io/INSPECTION-SERVICES/auth-preview.html',
   'เข้าสู่ระบบด้วยบัญชีของคุณ เปิดหัวข้อ มีรหัสลงทะเบียน / ต่ออายุ License แล้ววางรหัส กดเข้าสู่ระบบ รหัสใช้ได้ครั้งเดียว'
 ].join('\n'):'';
 async function copy(){try{await navigator.clipboard.writeText(instructions);setCodeMessage('คัดลอกข้อความสำหรับส่งลูกค้าแล้ว');}catch{setCodeMessage('คัดลอกอัตโนมัติไม่ได้ กรุณาเลือกข้อความแล้วคัดลอกเอง');}}

 async function save(){
  if(readOnly||busy)return;setBusy(true);setError('');
  try{
   const d=edit.plan==='lifetime'?null:new Date(edit.expires_at);
   if(d&&!Number.isFinite(d.getTime()))throw Error('กรุณาระบุวันหมดอายุ');
   if(edit.active&&d&&d.getTime()<=Date.now()&&!window.confirm('วันหมดอายุผ่านไปแล้ว ยืนยันบันทึกหรือไม่?'))return;
   await rpc('inspection_admin_set_license',{p_user_id:u.user_id,p_display_name:edit.display_name.trim(),p_plan:edit.plan,p_active:edit.active,p_expires_at:d?d.toISOString():null});
   await onSaved();
  }catch(e){setError(e instanceof Error?e.message:'บันทึกไม่สำเร็จ');}finally{setBusy(false);}
 }
 const inputClass='border border-slate-300 rounded-lg px-2 py-1.5 text-sm w-full disabled:bg-slate-100';
 return <article className="rounded-xl border border-slate-200 p-3 sm:p-4 grid grid-cols-1 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.9fr)] gap-4 items-start">
 <div className="min-w-0 space-y-2"><p className="text-xs font-semibold text-slate-500">บัญชีผู้ใช้</p><div className="font-medium break-all">{u.email||u.user_id}</div><input aria-label="ชื่อผู้ใช้" className={inputClass+' mt-1'} value={edit.display_name} disabled={readOnly||busy} onChange={e=>setEdit(p=>({...p,display_name:e.target.value}))}/><div className="text-xs text-slate-500 mt-1">เข้าใช้ล่าสุด: {u.last_sign_in_at?new Date(u.last_sign_in_at).toLocaleString('th-TH'):'—'}</div>
 <div className="flex flex-wrap gap-2 items-center text-xs"><span className="border rounded-md px-2 py-1 font-semibold">{readOnly?'ผู้ดูแลระบบ':'ลูกค้า'}</span><span className={'rounded-md px-2 py-1 '+(state(u)==='ใช้งานได้'?'bg-emerald-50 text-emerald-800':'bg-amber-50 text-amber-800')}>{state(u)}</span></div><p className="text-xs text-slate-500">รหัสผ่าน: เก็บแบบแฮช ไม่สามารถเรียกดูย้อนหลัง</p>{!readOnly&&resetCustomer&&<button type="button" disabled={busy||!u.email} onClick={openReset} className="border border-blue-400 text-blue-700 rounded-lg px-3 py-2 text-xs font-semibold">ตั้งรหัสผ่านใหม่</button>}</div>
 <div className="min-w-0 space-y-2"><p className="text-xs font-semibold text-slate-500">สิทธิ์และแพ็กเกจ</p><label className="block text-xs">แพ็กเกจ<select aria-label="แพ็กเกจ" className={inputClass} disabled={readOnly||busy} value={edit.plan} onChange={e=>{const plan=e.target.value as Plan;setEdit(p=>({...p,plan,expires_at:expiry(plan)}));setDays(daysFor(plan));}}>{Object.entries(plans).map(([p,label])=><option key={p} value={p}>{label}</option>)}</select></label><label className="block text-xs">วันหมดอายุ (เวลาท้องถิ่น)<input aria-label="วันหมดอายุ" type="datetime-local" className={inputClass} value={edit.expires_at} disabled={readOnly||busy||edit.plan==='lifetime'} onChange={e=>setEdit(p=>({...p,expires_at:e.target.value}))}/></label><label className="flex gap-2 items-center whitespace-nowrap"><input type="checkbox" checked={edit.active} disabled={readOnly||busy} onChange={e=>setEdit(p=>({...p,active:e.target.checked}))}/>เปิดใช้งาน</label></div>
 <div className="min-w-0 space-y-2"><p className="text-xs font-semibold text-slate-500">จัดการ License</p><button type="button" disabled={readOnly||busy} onClick={save} className="bg-blue-700 text-white rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-40">{readOnly?'Admin':busy?'กำลังบันทึก':'บันทึกสิทธิ์'}</button>{!readOnly&&<div className="flex flex-col items-stretch gap-2 mt-2">
 {edit.plan!=='lifetime'&&<label className="block text-xs">จำนวนวันสำหรับรหัส<input type="number" min="1" max="3650" step="1" aria-label="จำนวนวันสำหรับรหัส" disabled={busy} value={days} onChange={e=>setDays(Number(e.target.value))} className={inputClass}/></label>}
 <button type="button" disabled={busy} onClick={issue} className="block bg-emerald-700 text-white rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-40">สร้างรหัส License</button>
 <button type="button" disabled={busy} onClick={revoke} className="block border border-red-200 text-red-700 rounded-lg px-3 py-2 text-xs">ยกเลิกรหัสที่ยังไม่ใช้</button>
 <details className="border-t border-slate-200 pt-2"><summary className="cursor-pointer text-xs text-slate-500">จัดการเพิ่มเติม</summary><button type="button" disabled={busy||!u.email} onClick={()=>{setConfirmEmail('');setDeleteError('');setDeleteOpen(true);}} className="block bg-red-700 hover:bg-red-800 text-white rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-40">ลบผู้ใช้</button></details>
 </div>}
 {issued&&<div className="fixed inset-0 z-[150] bg-slate-900/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="รหัสลงทะเบียนที่สร้าง"><div className="bg-white rounded-2xl p-5 max-w-lg w-full space-y-3 shadow-xl"><h3 className="font-bold text-lg">รหัสลงทะเบียนลูกค้า</h3><p className="text-xs text-slate-600">แสดงรหัสนี้ครั้งเดียว กรุณาคัดลอกก่อนปิด รหัสใช้ได้ 7 วันสำหรับเปิดใช้งาน</p><textarea readOnly rows={9} value={instructions} className="border rounded-lg p-2 w-full text-xs"/><div className="flex gap-2"><button type="button" onClick={copy} className="bg-blue-700 text-white px-3 py-2 rounded-lg">คัดลอกข้อความส่งลูกค้า</button><button type="button" onClick={()=>{if(window.confirm('ปิดรหัสนี้? จะไม่สามารถเรียกดูรหัสเดิมได้อีก'))setIssued(null);}} className="border rounded-lg px-3 py-2">ปิด</button></div>{codeMessage&&<p role="status" className="text-xs text-emerald-700">{codeMessage}</p>}</div></div>}
 {resetOpen&&<div className="fixed inset-0 z-[160] bg-slate-900/65 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="ตั้งรหัสผ่านใหม่"><form onSubmit={submitReset} className="bg-white rounded-2xl p-5 max-w-md w-full max-h-[90vh] overflow-auto space-y-3 shadow-xl">
 <h3 className="font-bold text-lg">ตั้งรหัสผ่านใหม่ให้ลูกค้า</h3><p className="text-sm break-all">บัญชี: <strong>{u.email}</strong></p>
 {resetDone?<><p role="status" className="text-sm text-emerald-700">ตั้งรหัสใหม่สำเร็จ — ใช้เข้าสู่ระบบได้โดยไม่ต้องยืนยันอีเมล</p><label className="block text-sm">รหัสใหม่ (แสดงครั้งเดียว)<input readOnly type={showReset?'text':'password'} value={newPassword} className={inputClass}/></label><button type="button" onClick={()=>setShowReset(v=>!v)} className="text-blue-700 underline text-sm">{showReset?'ซ่อน':'แสดงรหัส'}</button><button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(newPassword);setResetError('คัดลอกแล้ว ส่งให้ลูกค้าทางช่องทางส่วนตัว');}catch{setShowReset(true);setResetError('กรุณาคัดลอกด้วยตนเอง');}}} className="border rounded-lg px-3 py-2 text-sm ml-2">คัดลอกรหัส</button><p className="text-xs text-slate-500">ไม่เก็บรหัสใหม่เพื่อดูย้อนหลัง ให้ลูกค้าเปลี่ยนรหัสเองหลังเข้าสู่ระบบ</p></>:<><p className="text-xs text-slate-500">เปลี่ยนเฉพาะรหัสบัญชี ไม่เปลี่ยน License หรือแฟ้มงานเดิม กรุณาตรวจสอบตัวตนลูกค้าก่อน</p><label className="block text-sm">อีเมลยืนยัน<input required autoComplete="off" value={resetEmail} onChange={e=>setResetEmail(e.target.value)} disabled={busy} className={inputClass}/></label><label className="block text-sm">รหัสใหม่<input required autoComplete="new-password" type={showReset?'text':'password'} value={newPassword} onChange={e=>setNewPassword(e.target.value)} disabled={busy} className={inputClass}/></label><div className="flex gap-2"><button type="button" disabled={busy} onClick={generateReset} className="border rounded px-2 py-1 text-xs">สุ่มรหัส</button><button type="button" onClick={()=>setShowReset(v=>!v)} className="border rounded px-2 py-1 text-xs">{showReset?'ซ่อน':'แสดงรหัส'}</button></div><label className="block text-sm">ยืนยันรหัสผ่านของ Admin<input required type="password" autoComplete="current-password" value={adminPassword} onChange={e=>setAdminPassword(e.target.value)} disabled={busy} className={inputClass}/></label></>}
 {resetError&&<p role={resetDone?'status':'alert'} className={resetDone?'text-xs text-emerald-700':'text-sm text-red-700'}>{resetError}</p>}<div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={closeReset} className="border rounded-lg px-3 py-2">{resetDone?'ปิด':'ยกเลิก'}</button>{!resetDone&&<button type="submit" disabled={busy} className="bg-blue-700 text-white rounded-lg px-3 py-2 font-semibold">{busy?'กำลังบันทึก…':'ยืนยันตั้งรหัสใหม่'}</button>}</div></form></div>}
 {deleteOpen&&<div className="fixed inset-0 z-[160] bg-slate-900/65 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="ยืนยันการลบผู้ใช้"><div className="bg-white rounded-2xl p-5 max-w-md w-full space-y-3 shadow-xl">
 <h3 className="font-bold text-lg text-red-700">ยืนยันการลบผู้ใช้ถาวร</h3>
 <p className="text-sm break-all">บัญชี: <strong>{u.email}</strong></p>
 <p className="text-sm text-slate-600">บัญชีและสิทธิ์ License จะถูกลบ รหัสที่ยังไม่ใช้จะถูกยกเลิก และไม่สามารถกู้คืนบัญชีเดิมได้ ไฟล์งานในเครื่องลูกค้าจะไม่ถูกลบ แต่บัญชีใหม่จะไม่สามารถเปิดพื้นที่บัญชีเดิมโดยอัตโนมัติ ควรให้ลูกค้าสำรองไฟล์ก่อนลบ หากต้องการหยุดใช้งานชั่วคราวให้ระงับสิทธิ์แทน</p>
 <label className="block text-sm font-semibold">พิมพ์อีเมลของบัญชีเพื่อยืนยัน<input autoComplete="off" value={confirmEmail} disabled={busy} onChange={e=>setConfirmEmail(e.target.value)} className={inputClass+' mt-1'}/></label>
 {deleteError&&<p role="alert" className="text-sm text-red-700">{deleteError}</p>}
 <div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={()=>setDeleteOpen(false)} className="border rounded-lg px-3 py-2">ยกเลิก</button><button type="button" disabled={busy||!u.email||confirmEmail.trim().toLowerCase()!==u.email.toLowerCase()} onClick={()=>void removeAccount()} className="bg-red-700 text-white rounded-lg px-3 py-2 font-semibold disabled:opacity-40">{busy?'กำลังลบ…':'ยืนยันลบผู้ใช้'}</button></div>
 </div></div>}
 {!issued&&codeMessage&&<p role="status" className="text-xs text-emerald-700 mt-1">{codeMessage}</p>}
 {error&&<p role="alert" className="text-xs text-red-700 mt-1">{error}</p>}</div>
 </article>;
}
type CustomerInput={email:string;display_name:string;password:string};
type CreateResult={user_id:string;email:string;license_initialized:boolean};
export function AdminLicensePanel({rpc,onClose,createCustomer,deleteCustomer,resetCustomer}:{rpc:Rpc;onClose:()=>void;createCustomer:(input:CustomerInput)=>Promise<CreateResult>;deleteCustomer:DeleteCustomer;resetCustomer?:ResetCustomer}){
 const [createOpen,setCreateOpen]=useState(false),[createBusy,setCreateBusy]=useState(false);
 const [initialCredentials,setInitialCredentials]=useState<{email:string;name:string;password:string}|null>(null),[credentialsVisible,setCredentialsVisible]=useState(false),[credentialsMessage,setCredentialsMessage]=useState('');
 const [customerName,setCustomerName]=useState(''),[customerEmail,setCustomerEmail]=useState(''),[customerPassword,setCustomerPassword]=useState(''),[showPassword,setShowPassword]=useState(false),[createError,setCreateError]=useState('');
 function closeCreate(){if(createBusy)return;setCreateOpen(false);setCustomerPassword('');setShowPassword(false);setCreateError('');}
 function generatePassword(){const bytes=crypto.getRandomValues(new Uint8Array(12));setCustomerPassword('Aa7!'+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(''));setShowPassword(false);}
 function openCreate(){setCustomerName('');setCustomerEmail('');generatePassword();setCreateError('');setCreateOpen(true);}
 function dismissCredentials(){if(!window.confirm('ปิดข้อมูลรหัสผ่านเริ่มต้น? ระบบจะไม่สามารถเรียกดูรหัสผ่านนี้ย้อนหลังได้'))return;setInitialCredentials(null);setCredentialsVisible(false);setCredentialsMessage('');}
 async function copyCredentials(){if(!initialCredentials)return;const c=initialCredentials;try{await navigator.clipboard.writeText(['TEAM INSPECTION PRO ELITE — ข้อมูลบัญชีเริ่มต้น','ชื่อ: '+c.name,'อีเมล: '+c.email,'รหัสผ่านเริ่มต้น: '+c.password,'เว็บไซต์: https://teaminspectionproelite.github.io/INSPECTION-SERVICES/auth-preview.html','หากยังไม่มีสิทธิ์ กรุณาใช้รหัส License ที่ได้รับแยกต่างหาก'].join('\n'));setCredentialsMessage('คัดลอกแล้ว กรุณาส่งให้ลูกค้าผ่านช่องทางส่วนตัวที่ปลอดภัย');}catch{setCredentialsVisible(true);setCredentialsMessage('คัดลอกอัตโนมัติไม่ได้ กรุณาคัดลอกข้อมูลด้วยตนเอง');}}

 async function submitCustomer(e:React.FormEvent){
   e.preventDefault();if(createBusy)return;
   const email=customerEmail.trim().toLowerCase(),name=customerName.trim();
   if(!name||!email||customerPassword.length<12||!/[A-Za-z]/.test(customerPassword)||!/[0-9]/.test(customerPassword)){setCreateError('กรุณากรอกข้อมูลครบถ้วน รหัสผ่านอย่างน้อย 12 ตัว มีตัวอักษรอังกฤษและตัวเลข');return;}
   setCreateBusy(true);setCreateError('');
   try{
     const result=await createCustomer({email,display_name:name,password:customerPassword});
     if(!result?.user_id)throw Error('ไม่พบผลยืนยัน กรุณารีเฟรชรายชื่อก่อนลองใหม่');
     if(alive.current){setInitialCredentials({email,name,password:customerPassword});setCredentialsVisible(false);setCredentialsMessage('');}
     setCustomerPassword('');setShowPassword(false);setCustomerName('');setCustomerEmail('');setCreateOpen(false);setQuery('');
     await load();if(alive.current)setMessage(result.license_initialized?'สร้างบัญชี '+email+' สำเร็จ — ยังไม่มีสิทธิ์ใช้งาน กรุณาสร้าง License ให้ลูกค้า':'สร้างบัญชี '+email+' สำเร็จ แต่ยังไม่ได้บันทึกข้อมูลสิทธิ์ กรุณาเลือกบัญชีและกำหนด License');
   }catch(e){setCreateError(e instanceof Error?e.message:'สร้างบัญชีไม่สำเร็จ กรุณารีเฟรชรายชื่อก่อนลองใหม่');}finally{setCreateBusy(false);}
 }
 const [users,setUsers]=useState<Account[]>([]),[loading,setLoading]=useState(true),[message,setMessage]=useState(''),[error,setError]=useState(''),[query,setQuery]=useState('');
 const rpcRef=useRef(rpc);rpcRef.current=rpc;
 const alive=useRef(false);
 async function load(saved=false){
   if(!alive.current)return;
   setLoading(true);setError('');setMessage('');
   try{
     // Database RPC revalidates the caller's current admin license, independently of the UI.
     const data=await rpcRef.current('inspection_admin_list_users');
     if(!Array.isArray(data))throw Error('ไม่พบข้อมูลบัญชี');
     if(alive.current){setUsers(data as Account[]);if(saved)setMessage('บันทึกสิทธิ์เรียบร้อยแล้ว');}
   }catch(e){if(alive.current){setUsers([]);setError(e instanceof Error?e.message:'ไม่สามารถเรียกดูบัญชีได้');}}
   finally{if(alive.current)setLoading(false);}
 }
 useEffect(()=>{alive.current=true;void load();return()=>{alive.current=false;};},[]);
 useEffect(()=>{const listener=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!createOpen&&!initialCredentials)onClose();};window.addEventListener('keydown',listener);return()=>window.removeEventListener('keydown',listener);},[onClose,createOpen,initialCredentials]);
 const rows=users.filter(u=>((u.email||'')+' '+(u.display_name||'')).toLowerCase().includes(query.trim().toLowerCase()));
 return <div className="fixed inset-0 z-[120] bg-slate-900/60 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-labelledby="admin-license-title">
 <section className="bg-white rounded-2xl shadow-xl max-w-6xl w-full max-h-[90vh] overflow-auto">
 <header className="sticky top-0 bg-slate-900 text-white p-4 flex items-center justify-between gap-3"><div><h2 id="admin-license-title" className="font-bold text-lg">จัดการบัญชีผู้ใช้และ License</h2><p className="text-xs text-slate-300">ผู้ดูแลระบบ · TEAM INSPECTION PRO ELITE</p></div><button type="button" onClick={onClose} className="border border-slate-500 rounded-lg px-3 py-2 text-sm">ปิด</button></header>
 <div className="p-4 space-y-4">
 <div className="grid grid-cols-3 gap-2 text-sm"><div className="bg-slate-100 p-3 rounded-xl">บัญชีทั้งหมด<strong className="block text-xl">{users.length}</strong></div><div className="bg-emerald-50 p-3 rounded-xl">ใช้งานได้<strong className="block text-xl">{users.filter(u=>state(u)==='ใช้งานได้').length}</strong></div><div className="bg-amber-50 p-3 rounded-xl">ยังไม่มีสิทธิ์ / ระงับ<strong className="block text-xl">{users.filter(u=>state(u)!=='ใช้งานได้').length}</strong></div></div>
 <div className="flex flex-wrap items-center gap-2"><input aria-label="ค้นหาบัญชี" placeholder="ค้นหาอีเมลหรือชื่อ" value={query} onChange={e=>setQuery(e.target.value)} className="border rounded-lg p-2 flex-1 min-w-[160px] text-sm"/><button type="button" onClick={()=>void load()} disabled={loading} className="border rounded-lg px-3 py-2 text-sm">รีเฟรช</button><button type="button" onClick={openCreate} className="bg-blue-700 text-white px-3 py-2 rounded-lg text-sm font-semibold">+ สร้างบัญชีลูกค้า</button></div>
 <p className="text-xs text-slate-500">สร้างบัญชีลูกค้าในหน้านี้ แล้วเลือกแพ็กเกจและจำนวนวันเพื่อออกรหัส License หรือบันทึกสิทธิ์โดยตรง รหัสใช้ได้ครั้งเดียว ไม่จัดเก็บไฟล์งานลูกค้า</p>
 {error&&<p role="alert" className="text-red-700 text-sm">{error}</p>}{message&&<p role="status" className="text-emerald-700 text-sm">{message}</p>}
 {loading?<p className="text-sm text-slate-500">กำลังโหลดรายชื่อ...</p>:<div className="space-y-3">{rows.map(u=><AccountRow key={u.user_id} u={u} rpc={rpcRef.current} onSaved={()=>load(true)} deleteCustomer={deleteCustomer} resetCustomer={resetCustomer} onDeleted={async()=>{await load();if(alive.current)setMessage('ลบบัญชีผู้ใช้สำเร็จ');}}/>)} {!rows.length&&!error&&<p className="p-4 text-slate-500">ไม่พบบัญชี</p>}</div>}
 {createOpen&&<div className="fixed inset-0 z-[140] bg-slate-900/60 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-labelledby="create-customer-title"><form onSubmit={submitCustomer} className="bg-white w-full max-w-md max-h-[90vh] overflow-auto rounded-2xl p-5 shadow-xl space-y-3">
 <h3 id="create-customer-title" className="text-lg font-bold">สร้างบัญชีลูกค้าใหม่</h3><p className="text-sm text-slate-500">บัญชีใหม่จะยังไม่เปิดสิทธิ์ใช้งาน จนกว่าจะได้รับ License</p>
 <label className="block text-sm font-semibold">ชื่อ-นามสกุล<input required maxLength={150} value={customerName} onChange={e=>setCustomerName(e.target.value)} disabled={createBusy} className="block w-full border border-slate-300 rounded-lg p-2 mt-1"/></label>
 <label className="block text-sm font-semibold">อีเมล<input required type="email" maxLength={254} autoComplete="off" value={customerEmail} onChange={e=>setCustomerEmail(e.target.value)} disabled={createBusy} className="block w-full border border-slate-300 rounded-lg p-2 mt-1"/></label>
 <label className="block text-sm font-semibold">รหัสผ่านเริ่มต้น<input required type={showPassword?'text':'password'} autoComplete="new-password" minLength={12} maxLength={128} value={customerPassword} onChange={e=>setCustomerPassword(e.target.value)} disabled={createBusy} className="block w-full border border-slate-300 rounded-lg p-2 mt-1"/></label>
 <div className="flex gap-2 flex-wrap"><button type="button" disabled={createBusy} onClick={generatePassword} className="border rounded-lg px-2 py-1 text-xs">สุ่มรหัสผ่านปลอดภัย</button><button type="button" onClick={()=>setShowPassword(v=>!v)} className="border rounded-lg px-2 py-1 text-xs">{showPassword?'ซ่อนรหัสผ่าน':'แสดงรหัสผ่าน'}</button></div>
 <p className="text-xs text-slate-500">ระบบสุ่มรหัสผ่านเฉพาะบัญชีให้อัตโนมัติ แก้ไขเองได้ (อย่างน้อย 12 ตัว มีตัวอักษรอังกฤษและตัวเลข) หลังสร้างจะแสดงข้อมูลให้คัดลอกได้ครั้งเดียว ตรวจสอบอีเมลกับลูกค้าก่อนสร้าง</p>
 {createError&&<p className="text-sm text-red-700" role="alert">{createError}</p>}
 <div className="flex justify-end gap-2"><button type="button" disabled={createBusy} onClick={closeCreate} className="border rounded-lg px-3 py-2">ยกเลิก</button><button type="submit" disabled={createBusy} className="bg-blue-700 text-white rounded-lg px-3 py-2 font-semibold disabled:opacity-50">{createBusy?'กำลังสร้างบัญชี…':'สร้างบัญชีลูกค้า'}</button></div>
 </form></div>}
 {initialCredentials&&<div className="fixed inset-0 z-[155] bg-slate-900/65 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-labelledby="initial-credentials-title"><div className="bg-white rounded-2xl max-w-md w-full p-5 space-y-3 shadow-xl">
 <h3 id="initial-credentials-title" className="text-lg font-bold text-emerald-800">สร้างบัญชีสำเร็จ — ข้อมูลเข้าสู่ระบบ</h3>
 <p className="text-sm">ชื่อ: {initialCredentials.name}</p><p className="text-sm break-all">อีเมล: {initialCredentials.email}</p>
 <label className="block text-sm font-semibold">รหัสผ่านเริ่มต้น<input readOnly type={credentialsVisible?'text':'password'} value={initialCredentials.password} className="block w-full border rounded-lg p-2 mt-1"/></label>
 <button type="button" onClick={()=>setCredentialsVisible(v=>!v)} className="text-sm text-blue-700 underline">{credentialsVisible?'ซ่อนรหัสผ่าน':'แสดงรหัสผ่าน'}</button>
 <p className="text-xs text-slate-600">ข้อมูลนี้แสดงครั้งเดียวในหน้านี้ ไม่บันทึกไว้ให้เรียกดูย้อนหลัง โปรดส่งให้ลูกค้าทางช่องทางที่ปลอดภัย และออกรหัส License แยกต่างหาก</p>
 {credentialsMessage&&<p role="status" className="text-xs text-slate-700">{credentialsMessage}</p>}
 <div className="flex flex-wrap gap-2 justify-end"><button type="button" onClick={dismissCredentials} className="border rounded-lg px-3 py-2 text-sm">ปิด</button><button type="button" onClick={()=>void copyCredentials()} className="bg-blue-700 text-white rounded-lg px-3 py-2 text-sm font-semibold">คัดลอกข้อมูลส่งลูกค้า</button></div>
 </div></div>}
 </div></section></div>;
}
