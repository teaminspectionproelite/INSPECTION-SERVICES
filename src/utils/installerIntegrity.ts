export async function verifyInstallerDigest(file:Blob,expected:string,packageName:string):Promise<boolean>{
 const maxBytes=(packageName==='ProElite-Inspection-Capacitor-TEST.apk'?40:20)*1024*1024;
 if(!/^[a-f0-9]{64}$/.test(expected)||file.size<8||file.size>maxBytes)return false;
 const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
 return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')===expected;
}
