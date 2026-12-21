// Reference device code (the web member app is gone): the iOS/Android apps
// port this check, the tests use it, and the secure runner's public source
// repository publishes it (secure-runner/publish-source.sh).
// Device-side check of the 보안 실행기 before anything is sealed for it.
// The runner returns a Confidential Space PKI token signed by Google. We check
// the certificate chain up to the pinned Confidential Space root, the token
// signature, that it is a production (non-debug) Confidential Space VM running
// a published image digest, and that it vouches for the very public key we
// are about to encrypt to. Only then is the lent key sealed with that key.
// @peculiar/x509 resolves its algorithms through tsyringe, which throws at
// import time unless a Reflect metadata polyfill is loaded first.
import 'reflect-metadata';
import {X509Certificate} from '@peculiar/x509';
import {attestationIssuer,attestationRootSha1,runnerAudience,type GrantRecord,type Release} from '@/domain/secure-runner';

export type RunnerKey={key:CryptoKey;keyHash:string;digest:string;release:string;verifiedAt:number};
const enc=new TextEncoder(),dec=new TextDecoder();
const hex=(b:ArrayBuffer|Uint8Array)=>Array.from(b instanceof Uint8Array?b:new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
function bytes(b64:string){const s=atob(b64);const out=new Uint8Array(s.length);for(let i=0;i<s.length;i++)out[i]=s.charCodeAt(i);return out;}
const b64url=(v:string)=>bytes(v.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-v.length%4)%4));
function toBase64(b:Uint8Array){let s='';for(const x of b)s+=String.fromCharCode(x);return btoa(s);}
export class AttestationError extends Error{}
const fail=(why:string):never=>{throw new AttestationError(why);};

type Claims={iss?:string;aud?:string|string[];exp?:number;nbf?:number;eat_nonce?:string|string[];swname?:string;dbgstat?:string;
 submods?:{container?:{image_digest?:string};confidential_space?:{support_attributes?:string[]}}};

export async function verifyRunnerAttestation(input:{token:string;publicKey:string;release?:string},nonce:string,published:string[],options:{rootSha1?:string;now?:number}={}):Promise<RunnerKey>{
 const now=options.now??Date.now();
 const [h,p,s,extra]=input.token.split('.');
 if(!h||!p||!s||extra!==undefined)fail('token_format');
 const header=JSON.parse(dec.decode(b64url(h))) as {alg?:string;x5c?:string[]};
 if(header.alg!=='RS256'||!Array.isArray(header.x5c)||header.x5c.length!==3)fail('token_header');
 const [leaf,intermediate,root]=header.x5c!.map(c=>new X509Certificate(bytes(c)));
 // The root must be Google's Confidential Space attestation root (pinned).
 const rootSha1=hex(await crypto.subtle.digest('SHA-1',root.rawData)).toUpperCase().match(/../g)!.join(':');
 if(rootSha1!==(options.rootSha1??attestationRootSha1))fail('root');
 const date=new Date(now);
 if(!await root.verify({publicKey:root,date}))fail('root_signature');
 if(!await intermediate.verify({publicKey:root,date}))fail('intermediate');
 if(!await leaf.verify({publicKey:intermediate,date}))fail('leaf');
 const signer=await leaf.publicKey.export({name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},['verify']);
 if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',signer,b64url(s) as BufferSource,enc.encode(h+'.'+p)))fail('signature');

 const claims=JSON.parse(dec.decode(b64url(p))) as Claims;
 if(claims.iss!==attestationIssuer)fail('issuer');
 if(!(Array.isArray(claims.aud)?claims.aud:[claims.aud]).includes(runnerAudience))fail('audience');
 if(!claims.exp||claims.exp*1000<now-60_000||(claims.nbf&&claims.nbf*1000>now+60_000))fail('expired');
 if(claims.swname!=='CONFIDENTIAL_SPACE')fail('not_confidential_space');
 if(claims.dbgstat!=='disabled-since-boot')fail('debug_image');
 if(!claims.submods?.confidential_space?.support_attributes?.includes('STABLE'))fail('image_support');
 const digest=claims.submods?.container?.image_digest??'';
 if(!published.includes(digest))fail('unpublished_image');
 const publicKey=bytes(input.publicKey);
 const keyHash=hex(await crypto.subtle.digest('SHA-256',publicKey));
 const nonces=Array.isArray(claims.eat_nonce)?claims.eat_nonce:[claims.eat_nonce];
 if(!nonces.includes(nonce))fail('nonce');
 if(!nonces.includes('zsr1-key:'+keyHash))fail('key_binding');
 const key=await crypto.subtle.importKey('spki',publicKey,{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
 return {key,keyHash,digest,release:input.release??'',verifiedAt:now};
}

let cached:RunnerKey|null=null;
// Fetches and checks a fresh attestation (cached for ten minutes per page).
export async function loadRunnerKey():Promise<RunnerKey>{
 if(cached&&Date.now()-cached.verifiedAt<10*60_000)return cached;
 const nonce=hex(crypto.getRandomValues(new Uint8Array(16)));
 const [att,rel]=await Promise.all([
  fetch('/api/secure-runner/attestation?nonce='+nonce,{cache:'no-store'}),
  fetch('/api/secure-runner/releases',{cache:'no-store'}),
 ]);
 if(!att.ok||!rel.ok)throw new AttestationError('unavailable');
 const releases=(await rel.json() as {releases:Release[]}).releases;
 // The newest two published images: a new release is published before it starts.
 cached=await verifyRunnerAttestation(await att.json(),nonce,releases.slice(0,2).map(r=>r.digest));
 return cached;
}
export async function sealForRunner(key:RunnerKey,record:GrantRecord){
 const plain=enc.encode(JSON.stringify(record));
 try{return 'zsr1:'+toBase64(new Uint8Array(await crypto.subtle.encrypt({name:'RSA-OAEP'},key.key,plain)));}
 finally{plain.fill(0);}
}
