// No release credential is needed in the browser or in Supabase.
// The queue exposes only the identity of an already owner-approved public preview.
const ENDPOINT='https://geleptwbxjoumxyxbhqa.supabase.co/functions/v1/proelite-version-center?queue=1';
const KEY='sb_publishable_v-AeQKI2OT9QRGVP1HVHbQ_STCiFAnk';
const SHA=/^[a-f0-9]{40}$/;
export function validateApproval(value){
 if(value===null)return null;
 if(!value||typeof value!=='object'||!SHA.test(value.sha||'')||!Number.isSafeInteger(value.build)||value.build<218||value.version!=='v1.0.'+value.build)throw Error('Invalid owner approval');
 return {sha:value.sha,build:value.build,version:value.version};
}
export async function readApproval(){
 const res=await fetch(ENDPOINT,{headers:{apikey:KEY,Accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
 if(!res.ok)throw Error('Owner approval service unavailable: '+res.status);
 const body=await res.json();
 if(!body||!Object.hasOwn(body,'candidate'))throw Error('Invalid owner approval response');
 return validateApproval(body.candidate);
}
const [sha,build]=process.argv.slice(2);
if(sha==='--poll'){
 const c=await readApproval();
 console.log(JSON.stringify(c));
}else{
 if(!SHA.test(sha||'')||!/^\d+$/.test(build||''))throw Error('Missing reviewed release identity');
 const c=await readApproval();
 if(!c||c.sha!==sha||String(c.build)!==build)throw Error('The exact candidate is not currently authorized by the owner');
 console.log('Owner authorization verified for '+c.version);
}
