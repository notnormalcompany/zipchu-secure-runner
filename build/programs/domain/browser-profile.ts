import { createCipheriv,createDecipheriv,randomBytes } from 'node:crypto';
import { gzipSync,gunzipSync } from 'node:zlib';
import { posix } from 'node:path';

// A per-user data key goes to that user's short-lived VM. The master wrapping
// key never enters a browser. Both ciphertexts bind their owner and purpose.
const MAGIC=Buffer.from('ZIPCHUAUTH1');
export const MAX_PROFILE_BYTES=64*1024*1024;
export const MAX_PROFILE_DATA_BYTES=40*1024*1024;
export type BrowserProfile={version:1;files:{name:string;data:string}[]};
export function sealBytes(bytes:Buffer,key:Buffer,binding:string):Buffer {
  if(key.length!==32||!binding)throw new Error('Invalid encryption context');
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(Buffer.from(binding));
  const encrypted=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return Buffer.concat([MAGIC,nonce,cipher.getAuthTag(),encrypted]);
}
export function openBytes(envelope:Buffer,key:Buffer,binding:string):Buffer {
  const nonceStart=MAGIC.length,tagStart=nonceStart+12,dataStart=tagStart+16;
  if(key.length!==32||envelope.length<dataStart||envelope.length>MAX_PROFILE_BYTES||!envelope.subarray(0,nonceStart).equals(MAGIC)||!binding)throw new Error('Invalid encrypted envelope');
  const decipher=createDecipheriv('aes-256-gcm',key,envelope.subarray(nonceStart,tagStart));
  decipher.setAAD(Buffer.from(binding));decipher.setAuthTag(envelope.subarray(tagStart,dataStart));
  return Buffer.concat([decipher.update(envelope.subarray(dataStart)),decipher.final()]);
}
export function profileBinding(userId:string) {return `zipchu:applyhome:profile:v1:${userId}`;}
export function wrapDataKey(userId:string,dataKey:Buffer,masterKey:Buffer) {return sealBytes(dataKey,masterKey,`zipchu:applyhome:data-key:v1:${userId}`).toString('base64');}
export function unwrapDataKey(userId:string,wrapped:string,masterKey:Buffer) {
  const key=openBytes(Buffer.from(wrapped,'base64'),masterKey,`zipchu:applyhome:data-key:v1:${userId}`);
  if(key.length!==32)throw new Error('Invalid data key');return key;
}
export function validateProfile(raw:unknown):BrowserProfile {
  const value=raw as BrowserProfile;
  if(value?.version!==1||!Array.isArray(value.files)||value.files.length>10000)throw new Error('Invalid browser profile');
  const names=new Set<string>();let bytes=0;
  for(const file of value.files){
    if(!file||typeof file.name!=='string'||file.name.length>500||file.name.includes('\\')||file.name.includes('\0')||file.name.startsWith('/')||file.name.endsWith('/')||file.name.split('/').includes('..')||posix.normalize(file.name)!==file.name||file.name==='.'||names.has(file.name))throw new Error('Unsafe browser profile path');
    if(typeof file.data!=='string'||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.data))throw new Error('Invalid browser profile data');
    names.add(file.name);bytes+=Buffer.byteLength(file.data,'base64');
    if(bytes>MAX_PROFILE_DATA_BYTES)throw new Error('Browser profile exceeds limit');
  }
  return value;
}
export function encryptProfile(profile:BrowserProfile,userId:string,key:Buffer):Buffer {
  return sealBytes(gzipSync(Buffer.from(JSON.stringify(validateProfile(profile)))),key,profileBinding(userId));
}
export function decryptProfile(envelope:Buffer,userId:string,key:Buffer):BrowserProfile {
  const raw=gunzipSync(openBytes(envelope,key,profileBinding(userId)),{maxOutputLength:MAX_PROFILE_BYTES});
  return validateProfile(JSON.parse(raw.toString()));
}

export type PreservedCookie={name:string;value:string;domain:string;path:string;expires:number;httpOnly:boolean;secure:boolean;sameSite:'Strict'|'Lax'|'None';partitionKey?:string};
export function restorableCookies(raw:unknown,nowSeconds=Date.now()/1000):PreservedCookie[]{
 if(!Array.isArray(raw)||raw.length>500)throw new Error('Invalid browser cookies');
 const output:PreservedCookie[]=[];
 for(const item of raw){
  const c=item as PreservedCookie;
  if(!c||typeof c.domain!=='string'||typeof c.name!=='string'||!c.name||c.name.length>256||typeof c.value!=='string'||Buffer.byteLength(c.value)>10000||typeof c.path!=='string'||!c.path.startsWith('/')||c.path.length>1024||!Number.isFinite(c.expires)||typeof c.httpOnly!=='boolean'||typeof c.secure!=='boolean'||!['Strict','Lax','None'].includes(c.sameSite))throw new Error('Invalid browser cookie');
  const host=c.domain.replace(/^\./,'');
  if(!(host==='applyhome.co.kr'||host.endsWith('.applyhome.co.kr')||host==='yeskey.or.kr'||host.endsWith('.yeskey.or.kr')))continue;
  if(c.expires!==-1&&c.expires<=nowSeconds)continue;
  if(c.partitionKey!==undefined){try{const origin=new URL(c.partitionKey);if(origin.protocol!=='https:'||!(origin.hostname==='applyhome.co.kr'||origin.hostname.endsWith('.applyhome.co.kr')))continue;}catch{continue;}}
  output.push({name:c.name,value:c.value,domain:c.domain,path:c.path,expires:c.expires,httpOnly:c.httpOnly,secure:c.secure,sameSite:c.sameSite,...(c.partitionKey?{partitionKey:c.partitionKey}:{})});
 }
 return output;
}
