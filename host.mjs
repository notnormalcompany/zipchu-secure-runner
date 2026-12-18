// 집츄 보안 실행기 (Confidential Space workload).
//
// Everything that can turn a stored credential into plaintext runs here and
// nowhere else: the KMS key that unseals lent keys only answers this image
// (workload identity condition on the image digest), and the browser programs
// that type the values are baked into the same image. The 집츄 server sends
// data (sealed keys, ciphertext, plans), never code.
//
// Rules this file keeps:
// - Plaintext credentials and profile keys never leave this process except to
//   the session's own local browser program over loopback.
// - Session working files live on tmpfs only (checked at start).
// - Each session runs as its own Unix user, with its own directory, and its
//   Chromium can reach only the hosts baked into build/runner.json.
// - Logs carry ids, kinds and outcomes only.
import {createServer,request as httpRequest} from 'node:http';
import {connect} from 'node:net';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readFile,writeFile,mkdir,rm,chown} from 'node:fs/promises';
import {createHash,randomBytes,publicEncrypt,privateDecrypt,createPublicKey,constants,timingSafeEqual} from 'node:crypto';
import {encryptProfile,decryptProfile,openBytes} from './build/programs/domain/browser-profile.ts';

const here=new URL('.',import.meta.url).pathname;
const build=JSON.parse(await readFile(here+'build/runner.json','utf8'));
const TEE_SOCKET='/run/container_launcher/teeserver.sock';
const CLAIMS_TOKEN='/run/container_launcher/attestation_verifier_claims_token';
// Inside Confidential Space the launcher socket exists. Only outside it (local
// development and tests) may a private key come from the environment; such a
// runner cannot produce an attestation, so no device will seal to it.
const confidential=existsSync(TEE_SOCKET);
const WORK=process.env.RUNNER_WORK||'/work';
const MAX_SESSIONS=Math.min(16,Math.max(1,Number(process.env.RUNNER_MAX_SESSIONS||6)));
const LISTEN_PORT=Number(process.env.RUNNER_PORT||8080);
const tokenHash=process.env.RUNNER_TOKEN_SHA256?Buffer.from(process.env.RUNNER_TOKEN_SHA256,'hex'):null;
const publicKeyPem=confidential?build.publicKeyPem:(process.env.RUNNER_DEV_PUBLIC_KEY||build.publicKeyPem);
const publicKeyDer=createPublicKey(publicKeyPem).export({type:'spki',format:'der'});
const keyHash=createHash('sha256').update(publicKeyDer).digest('hex');
// Per-session Unix users need root; a local development runner skips them.
const asRoot=process.getuid?.()===0;
if(confidential&&!asRoot)throw new Error('runner must start as root to separate sessions');
const own=(path,uid)=>asRoot?chown(path,uid,uid):undefined;
const log=(event,fields={})=>console.log(JSON.stringify({at:new Date().toISOString(),event,...fields}));

if(!tokenHash||tokenHash.length!==32)throw new Error('RUNNER_TOKEN_SHA256 is required');
if(confidential){
 // Cookies and decrypted profiles must not touch the persistent disk.
 const mounts=await readFile('/proc/mounts','utf8');
 for(const dir of [WORK,'/tmp'])if(!mounts.split('\n').some(l=>{const p=l.split(' ');return p[1]===dir&&p[2]==='tmpfs';}))throw new Error(dir+' must be tmpfs');
}

// ---------- KMS (Workload Identity Federation with the attestation token) ----------
let federated=null;
async function accessToken(){
 if(federated&&federated.until>Date.now()+120_000)return federated.token;
 const subject=(await readFile(CLAIMS_TOKEN,'utf8')).trim();
 const body=new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:token-exchange',audience:build.wipAudience,scope:'https://www.googleapis.com/auth/cloud-platform',
  requested_token_type:'urn:ietf:params:oauth:token-type:access_token',subject_token:subject,subject_token_type:'urn:ietf:params:oauth:token-type:jwt'});
 const r=await fetch('https://sts.googleapis.com/v1/token',{method:'POST',body,signal:AbortSignal.timeout(15_000)});
 if(!r.ok)throw new Error('sts_'+r.status);
 const v=await r.json();federated={token:v.access_token,until:Date.now()+Number(v.expires_in||3600)*1000};
 return federated.token;
}
async function rsaDecrypt(ciphertext){
 if(!confidential){
  if(!process.env.RUNNER_DEV_PRIVATE_KEY)throw new Error('no_dev_key');
  return privateDecrypt({key:process.env.RUNNER_DEV_PRIVATE_KEY,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},ciphertext);
 }
 const r=await fetch(`https://cloudkms.googleapis.com/v1/${build.kmsKeyVersion}:asymmetricDecrypt`,{method:'POST',signal:AbortSignal.timeout(15_000),
  headers:{authorization:'Bearer '+await accessToken(),'content-type':'application/json'},body:JSON.stringify({ciphertext:ciphertext.toString('base64')})});
 if(!r.ok)throw new Error('kms_'+r.status);
 return Buffer.from((await r.json()).plaintext,'base64');
}
// zsr1: RSA-OAEP-SHA256 over a small JSON record. The record names its owner,
// so a sealed value moved to another user, version or purpose is refused.
export function seal(record){
 return 'zsr1:'+publicEncrypt({key:publicKeyPem,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(JSON.stringify(record))).toString('base64');
}
async function unseal(value,type){
 if(typeof value!=='string'||!/^zsr1:[A-Za-z0-9+/]+={0,2}$/.test(value)||value.length>1024)throw new Error('bad_seal');
 const plain=await rsaDecrypt(Buffer.from(value.slice(5),'base64'));
 try{const record=JSON.parse(plain.toString());if(record?.t!==type)throw new Error('bad_seal_type');return record;}
 finally{plain.fill(0);}
}
const key32=v=>{const k=Buffer.from(String(v??''),'base64');if(k.length!==32)throw new Error('bad_key');return k;};

// ---------- credentials ----------
const credentialBinding=(u,v)=>`zipchu:financial-auth:v2:${u}:${v}:credentials`;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Opens credentials with a lent key. The sealed grant names user, version,
// device and expiry; editing any of them in the database breaks this check.
async function openCredentials({userId,version,encrypted,sealedGrant}){
 if(typeof userId!=='string'||!userId||userId.length>128||!uuid.test(String(version)))throw new Error('bad_request');
 const grant=await unseal(sealedGrant,'grant');
 if(grant.u!==userId||grant.v!==version)throw new Error('grant_mismatch');
 if(grant.e!=='never'&&!(Date.parse(grant.e)>Date.now()))throw new Error('grant_expired');
 const key=key32(grant.k);grant.k='';
 let plain;
 try{
  plain=openBytes(Buffer.from(String(encrypted),'base64'),key,credentialBinding(userId,version));
  const raw=JSON.parse(plain.toString());
  if(!/^\d{6}[1-8]\d{6}$/.test(raw.residentNumber)||!/^\d{6}$/.test(raw.pin))throw new Error('bad_credentials');
  if(raw.phone!==undefined&&!/^01[016789]\d{7,8}$/.test(raw.phone))throw new Error('bad_credentials');
  if(raw.name!==undefined&&!/^[가-힣A-Za-z ]{1,30}$/.test(raw.name))throw new Error('bad_credentials');
  if(typeof raw.consent!=='string'||raw.consent.length>40)throw new Error('bad_credentials');
  return {residentNumber:raw.residentNumber,pin:raw.pin,consent:raw.consent,...(raw.phone?{phone:raw.phone}:{}),...(raw.name?{name:raw.name}:{})};
 }finally{key.fill(0);plain?.fill(0);}
}
const wipe=c=>{if(c){c.pin='';c.residentNumber='';c.phone='';c.name='';}};

// ---------- egress: per-session CONNECT proxy, baked host list ----------
function hostAllowed(host,list){
 host=host.toLowerCase();
 return list.some(p=>p.startsWith('*.')?host.endsWith(p.slice(1))&&host.length>p.length-1:host===p);
}
function startProxy(list){
 return new Promise((resolve,reject)=>{
  const server=createServer((req,res)=>{res.writeHead(403);res.end();});
  server.on('connect',(req,socket,head)=>{
   // A browser that resets a refused or finished tunnel must not crash the host
   // (an unhandled ECONNRESET rebooted the VM on 2026-12-10).
   socket.on('error',()=>{});
   const m=/^([a-z0-9.-]+):(\d+)$/i.exec(req.url||'');
   if(!m||m[2]!=='443'||!hostAllowed(m[1],list)){socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');return;}
   const upstream=connect(443,m[1],()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head?.length)upstream.write(head);upstream.pipe(socket);socket.pipe(upstream);});
   upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
  });
  server.on('clientError',(_e,socket)=>socket.destroy());
  server.on('error',reject);
  server.listen(0,'127.0.0.1',()=>resolve(server));
 });
}

// ---------- sessions ----------
const kinds={
 court:{program:'program-court.mjs',maxMs:10*60_000,hosts:build.hosts.court},
 auth:{program:'program-auth.mjs',maxMs:15*60_000,hosts:build.hosts.auth},
 apply:{program:'program-apply.mjs',maxMs:40*60_000,hosts:build.hosts.apply},
 qualification:{program:'program-qualification.mjs',maxMs:5*60_000,hosts:build.hosts.qualification},
};
const sessions=new Map();
const slots=new Set(Array.from({length:16},(_,i)=>i+1));
const outputs=new Set(['ready.json','result.json','status.json','result.enc','qualification.enc']);
const calls={court:['step'],auth:['control','inspect'],apply:['step','view','practice','close'],qualification:[]};
const secretPaths={court:'/secret',auth:'/automation',apply:'/secret'};

// The browser agent sees masked screenshots; it may only call the baked model host.
function checkAgents(value,depth=0){
 if(depth>6||!value||typeof value!=='object')return;
 if(typeof value.endpoint==='string'){const u=new URL(value.endpoint);if(u.protocol!=='https:'||!build.agentHosts.includes(u.hostname))throw new Error('agent_host');}
 for(const v of Object.values(value))checkAgents(v,depth+1);
}
async function freePort(){const s=await startProxy([]);const p=s.address().port;s.close();return p;}

async function createSession(body){
 const kind=kinds[body.kind];
 if(!kind||!uuid.test(String(body.id))||typeof body.userId!=='string'||!body.userId||body.userId.length>128)throw new Error('bad_request');
 if(sessions.has(body.id))return {ok:true,existing:true};
 if(sessions.size>=MAX_SESSIONS)throw Object.assign(new Error('busy'),{status:503});
 const config=body.config&&typeof body.config==='object'?body.config:{};
 checkAgents(config);
 if(body.kind==='apply'&&!(config.site?.hosts??[]).every(h=>hostAllowed(h,kind.hosts)))throw new Error('site_host');
 const slot=[...slots][0];slots.delete(slot);
 const uid=20000+slot,dir=`${WORK}/s-${body.id}`;
 const session={id:body.id,kind:body.kind,userId:body.userId,slot,dir,uses:0,controlSecret:typeof body.controlSecret==='string'?body.controlSecret:null,profileKey:randomBytes(32),exited:false};
 sessions.set(body.id,session);
 try{
  await mkdir(dir,{mode:0o700});await own(dir,uid);
  // A restored profile is re-encrypted under a fresh key that only this
  // runner knows; the server receives that key sealed.
  if(body.profile?.restore){
   const old=body.profile.key?.sealed?await unseal(body.profile.key.sealed,'profile'):null;
   if(old&&old.u!==body.userId)throw new Error('profile_owner');
   const oldKey=old?key32(old.k):key32(body.profile.key?.legacy);
   try{
    const restored=decryptProfile(Buffer.from(body.profile.restore,'base64'),body.userId,oldKey);
    await writeFile(dir+'/restore.enc',encryptProfile(restored,body.userId,session.profileKey),{mode:0o600});await own(dir+'/restore.enc',uid);
    config.restore=true;
   }finally{oldKey.fill(0);}
  }else if(body.kind!=='apply')config.restore=false;
  config.userId=body.userId;
  config.dataKey=session.profileKey.toString('base64');
  if(session.controlSecret)config.controlSecret=session.controlSecret;
  if(body.resultKey)config.resultKey=key32(body.resultKey).toString('base64');
  await writeFile(dir+'/config.json',JSON.stringify(config),{mode:0o600});await own(dir+'/config.json',uid);
  session.proxy=await startProxy(kind.hosts);
  session.port=await freePort();
  const child=spawn(process.execPath,['--experimental-strip-types',here+'build/programs/'+kind.program],{cwd:dir,...(asRoot?{uid,gid:uid}:{}),stdio:'ignore',
   env:{PATH:process.env.PATH,PLAYWRIGHT_BROWSERS_PATH:process.env.PLAYWRIGHT_BROWSERS_PATH??'/ms-playwright',HOME:dir,TMPDIR:dir,ZIPCHU_ROOT:dir,PORT:String(session.port),ZIPCHU_PROXY:'127.0.0.1:'+session.proxy.address().port,NODE_ENV:'production'}});
  session.child=child;
  child.on('exit',code=>{session.exited=true;log('session_exit',{id:session.id,kind:session.kind,code});});
  const until=Math.min(kind.maxMs,body.expiresAt?Date.parse(body.expiresAt)-Date.now():kind.maxMs);
  session.timer=setTimeout(()=>closeSession(session.id).catch(()=>{}),Math.max(1000,until));
  log('session_start',{id:session.id,kind:session.kind,restored:!!config.restore});
  return {ok:true};
 }catch(error){await closeSession(body.id).catch(()=>{});throw error;}
}
async function closeSession(id){
 const s=sessions.get(id);if(!s)return {closed:false};
 sessions.delete(id);clearTimeout(s.timer);
 if(s.child&&!s.exited){s.child.kill('SIGTERM');await new Promise(r=>setTimeout(r,3000));if(!s.exited)s.child.kill('SIGKILL');}
 s.proxy?.close();s.profileKey.fill(0);s.controlSecret=null;
 await rm(s.dir,{recursive:true,force:true});
 slots.add(s.slot);
 log('session_close',{id,kind:s.kind});
 return {closed:true};
}
function local(session,path,payload,authorization,timeout){
 return new Promise((resolve,reject)=>{
  const data=Buffer.from(JSON.stringify(payload));
  const req=httpRequest({host:'127.0.0.1',port:session.port,path,method:'POST',timeout,headers:{'content-type':'application/json','content-length':data.length,...(authorization?{authorization}:{})}},res=>{
   const chunks=[];let size=0;
   res.on('data',c=>{size+=c.length;if(size>3_200_000){req.destroy();reject(new Error('too_large'));}else chunks.push(c);});
   res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks)}));
  });
  req.on('timeout',()=>req.destroy(new Error('timeout')));req.on('error',reject);
  // Zero the payload only once the socket is done with it (it may still be queued).
  req.on('close',()=>data.fill(0));
  req.end(data);
 });
}

// ---------- attestation ----------
function teeToken(body){
 return new Promise((resolve,reject)=>{
  const req=httpRequest({socketPath:TEE_SOCKET,path:'/v1/token',method:'POST',headers:{'content-type':'application/json'},timeout:15_000},res=>{
   let raw='';res.on('data',c=>raw+=c);res.on('end',()=>res.statusCode===200?resolve(raw.trim()):reject(new Error('tee_'+res.statusCode)));
  });
  req.on('error',reject);req.end(JSON.stringify(body));
 });
}

// ---------- HTTP ----------
async function readBody(req,limit){
 const chunks=[];let size=0;
 for await(const c of req){size+=c.length;if(size>limit)throw Object.assign(new Error('too_large'),{status:413});chunks.push(c);}
 const raw=Buffer.concat(chunks);
 try{return raw.length?JSON.parse(raw.toString()):{};}finally{raw.fill(0);}
}
function authorized(req){
 const supplied=createHash('sha256').update(String(req.headers['x-runner-token']??'')).digest();
 return timingSafeEqual(supplied,tokenHash);
}
const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};

const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://runner');
 try{
  if(req.method==='GET'&&url.pathname==='/health')return json(res,200,{ok:true,release:build.release,confidential,sessions:sessions.size,max:MAX_SESSIONS});
  // Public: anyone may ask this runner to prove what it is and which key it uses.
  if(req.method==='GET'&&url.pathname==='/attestation'){
   const nonce=url.searchParams.get('nonce')??'';
   if(!/^[0-9a-f]{32,64}$/.test(nonce))return json(res,400,{error:'nonce'});
   if(!confidential)return json(res,503,{error:'not_confidential'});
   const token=await teeToken({audience:build.audience,token_type:'PKI',nonces:[nonce,'zsr1-key:'+keyHash]});
   return json(res,200,{token,publicKey:publicKeyDer.toString('base64'),keyHash,keyVersion:build.kmsKeyVersion,release:build.release});
  }
  if(req.method==='GET'&&url.pathname==='/key')return json(res,200,{publicKey:publicKeyDer.toString('base64'),keyHash,release:build.release,confidential});
  if(!authorized(req))return json(res,401,{error:'unauthorized'});

  if(req.method==='POST'&&url.pathname==='/verify-credentials'){
   const body=await readBody(req,16_384);let c;
   try{c=await openCredentials(body);return json(res,200,{ok:true,phoneDigest:c.phone?createHash('sha256').update('zipchu-phone:'+c.phone).digest('hex'):null});}
   catch(e){return json(res,400,{ok:false,error:String(e.message).slice(0,40)});}
   finally{wipe(c);}
  }
  if(req.method==='POST'&&url.pathname==='/sessions')return json(res,200,await createSession(await readBody(req,100*1024*1024)));
  const m=/^\/sessions\/([0-9a-f-]{36})(?:\/(file|call|credentials|profile)(?:\/([a-z.]+))?)?$/.exec(url.pathname);
  if(!m)return json(res,404,{error:'not_found'});
  const session=sessions.get(m[1]);
  if(req.method==='DELETE'&&!m[2])return json(res,200,await closeSession(m[1]));
  if(!session)return json(res,404,{error:'no_session'});
  if(req.method==='GET'&&!m[2])return json(res,200,{running:!session.exited,kind:session.kind});
  if(req.method==='GET'&&m[2]==='file'){
   if(!outputs.has(m[3]??''))return json(res,404,{error:'not_found'});
   try{const bytes=await readFile(session.dir+'/'+m[3]);res.writeHead(200,{'content-type':'application/octet-stream','cache-control':'no-store','x-running':String(!session.exited)});return res.end(bytes);}
   catch{return json(res,404,{error:'missing',running:!session.exited});}
  }
  // The saved login profile, encrypted under this session's key, with that key sealed.
  if(req.method==='GET'&&m[2]==='profile'){
   if(session.kind!=='auth')return json(res,404,{error:'not_found'});
   const bytes=await readFile(session.dir+'/profile.enc');
   return json(res,200,{encrypted:bytes.toString('base64'),sha256:createHash('sha256').update(bytes).digest('hex'),sealedKey:seal({t:'profile',k:session.profileKey.toString('base64'),u:session.userId})});
  }
  if(req.method==='POST'&&m[2]==='call'){
   if(!calls[session.kind].includes(m[3]??''))return json(res,404,{error:'not_found'});
   const body=await readBody(req,64_000);
   const r=await local(session,'/'+m[3],body,req.headers.authorization,m[3]==='control'?150_000:90_000);
   res.writeHead(r.status??502,{'content-type':'application/json','cache-control':'no-store'});return res.end(r.body);
  }
  if(req.method==='POST'&&m[2]==='credentials'){
   const path=secretPaths[session.kind];
   if(!path||!session.controlSecret)return json(res,404,{error:'not_found'});
   // Bounded per session: a run cannot become a PIN-guessing loop.
   if(++session.uses>10)return json(res,429,{error:'too_many'});
   const body=await readBody(req,16_384);
   if(body.userId!==session.userId)return json(res,403,{error:'owner'});
   let c;
   try{
    c=await openCredentials(body);
    log('credentials_used',{id:session.id,kind:session.kind});
    const r=await local(session,path,c,'Bearer '+session.controlSecret,70_000);
    res.writeHead(r.status??502,{'content-type':'application/json','cache-control':'no-store'});return res.end(r.body);
   }finally{wipe(c);}
  }
  return json(res,404,{error:'not_found'});
 }catch(error){
  log('request_error',{path:url.pathname,error:String(error?.message??error).slice(0,60)});
  if(!res.headersSent)json(res,error?.status??500,{error:String(error?.message??'error').slice(0,60)});
 }
});
server.requestTimeout=180_000;
server.listen(LISTEN_PORT,'127.0.0.1',()=>log('listening',{port:LISTEN_PORT,release:build.release,confidential,keyHash}));

// TLS terminates inside the TEE: Caddy obtains the certificate at boot and
// keeps it on tmpfs. If Caddy stops, the whole runner stops and restarts.
if(process.env.RUNNER_DOMAIN){
 const caddy=spawn('/usr/bin/caddy',['run','--config',here+'Caddyfile','--adapter','caddyfile'],{stdio:'inherit',env:{...process.env,XDG_DATA_HOME:WORK+'/.caddy',XDG_CONFIG_HOME:WORK+'/.caddy'}});
 caddy.on('exit',code=>{log('caddy_exit',{code});process.exit(1);});
}
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,async()=>{for(const id of [...sessions.keys()])await closeSession(id).catch(()=>{});process.exit(0);});
