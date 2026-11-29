// Admin-only customer password replacement. Never store or return passwords.
const origin='https://teaminspectionproelite.github.io';
Deno.serve(async(req:Request)=>{
 const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS','Vary':'Origin','Content-Type':'application/json','Cache-Control':'no-store'};
 const reply=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
 if(req.method!=='POST')return reply(405,{error:'METHOD'});
 if(req.headers.get('origin')&&req.headers.get('origin')!==origin)return reply(403,{error:'ORIGIN'});
 const auth=req.headers.get('authorization')||'';
 if(!/^Bearer [^\s]+$/i.test(auth))return reply(401,{error:'AUTH'});
 const url=Deno.env.get('SUPABASE_URL'),anon=Deno.env.get('SUPABASE_ANON_KEY'),service=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
 if(!url||!anon||!service)return reply(503,{error:'CONFIG'});
 const caller={apikey:anon,Authorization:auth,'Content-Type':'application/json'};
 const privileged={apikey:service,Authorization:'Bearer '+service,'Content-Type':'application/json'};
 let freshToken='';
 try{
  const u=await fetch(url+'/auth/v1/user',{headers:caller,signal:AbortSignal.timeout(6000)});
  if(!u.ok)return reply(401,{error:'AUTH'});
  const identity=await u.json();
  if(!identity.id||!identity.email)return reply(401,{error:'AUTH'});
  const check=await fetch(url+'/rest/v1/rpc/inspection_is_admin',{method:'POST',headers:caller,body:'{}',signal:AbortSignal.timeout(6000)});
  if(!check.ok||await check.json()!==true)return reply(403,{error:'ADMIN'});
  const raw=await req.text();if(raw.length>4096)return reply(400,{error:'INPUT'});
  let d;try{d=JSON.parse(raw);}catch{return reply(400,{error:'INPUT'});}
  const target=typeof d?.user_id==='string'?d.user_id:'';
  const email=typeof d?.confirm_email==='string'?d.confirm_email.trim().toLowerCase():'';
  const password=typeof d?.password==='string'?d.password:'';
  const adminPassword=typeof d?.admin_password==='string'?d.admin_password:'';
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target)||!email||email.length>254||password.length<12||new TextEncoder().encode(password).length>72||!/[A-Za-z]/.test(password)||!/[0-9]/.test(password)||!adminPassword||adminPassword.length>256)return reply(400,{error:'INPUT'});
  if(target.toLowerCase()===identity.id.toLowerCase())return reply(403,{error:'ADMIN_TARGET'});
  const reauth=await fetch(url+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:anon,'Content-Type':'application/json'},body:JSON.stringify({email:identity.email,password:adminPassword}),signal:AbortSignal.timeout(6000)});
  if(!reauth.ok)return reply(reauth.status===429?429:403,{error:'REAUTH'});
  const fresh=await reauth.json();freshToken=typeof fresh.access_token==='string'?fresh.access_token:'';
  if(!freshToken||fresh.user?.id!==identity.id)return reply(403,{error:'REAUTH'});
  const confirmed={apikey:anon,Authorization:'Bearer '+freshToken,'Content-Type':'application/json'};
  const list=await fetch(url+'/rest/v1/rpc/inspection_admin_list_users',{method:'POST',headers:confirmed,body:'{}',signal:AbortSignal.timeout(6000)});
  if(!list.ok)return reply(403,{error:'ADMIN'});
  const users=await list.json();
  const customer=Array.isArray(users)?users.find(u=>u.user_id===target):null;
  if(!customer||customer.role!=='customer'||typeof customer.email!=='string'||customer.email.toLowerCase()!==email)return reply(409,{error:'TARGET'});
  const changed=await fetch(url+'/auth/v1/admin/users/'+encodeURIComponent(target),{method:'PUT',headers:privileged,body:JSON.stringify({password}),signal:AbortSignal.timeout(10000)});
  if(!changed.ok)return reply(changed.status===422||changed.status===400?400:502,{error:changed.status===422||changed.status===400?'PASSWORD':'UPDATE'});
  const result=await changed.json();
  if((result.id||result.user?.id)!==target)return reply(502,{error:'UPDATE'});
  return reply(200,{updated:true,user_id:target});
 }catch{return reply(502,{error:'UPDATE'});}
 finally{if(freshToken)try{await fetch(url+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:anon,Authorization:'Bearer '+freshToken},signal:AbortSignal.timeout(3000)});}catch{}}
});
