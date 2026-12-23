// A fixed user-controlled authentication surface. Never accepts executable code,
// shell commands, arbitrary URLs, application submissions or profile downloads.
export const authBrowserProgram=String.raw`
import {chromium as pw} from 'playwright-core';
import chromium from '@sparticuz/chromium';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {randomUUID,createHash,timingSafeEqual} from 'node:crypto';
import {encryptProfile,decryptProfile,sealBytes} from './domain/browser-profile.ts';
import {collectProfile,restoreProfile,saveSessionCookies,loadSessionCookies} from './cloud/browser-profile-files.ts';
import {createFinancialDriver} from './financial-driver.mjs';
import {createQualificationReader} from './qualification-reader.mjs';
import {createRegistryReader} from './registry-reader.mjs';
import {createLoginAgent} from './login-agent.mjs';
const root=process.env.ZIPCHU_ROOT||'/vercel/sandbox/zipchu-auth';
const config=JSON.parse(await readFile(root+'/config.json','utf8'));
await rm(root+'/config.json');
const key=Buffer.from(config.dataKey,'base64');
// Lookup results are read by the server; the session profile key is not.
const resultKey=config.resultKey?Buffer.from(config.resultKey,'base64'):key;delete config.resultKey;
const secretHash=createHash('sha256').update('Bearer '+config.controlSecret).digest();
delete config.dataKey;delete config.controlSecret;
const login='https://www.applyhome.co.kr/co/coz/selectComplexLoginView.do';
const account='https://www.applyhome.co.kr/co/cob/selectSubscrptLmttCnList.do';
const allowed=new Set(['www.applyhome.co.kr','static.applyhome.co.kr','4user.yeskey.or.kr','cert.yeskey.or.kr','static.nid.naver.com','netfunnel.applyhome.co.kr']);
let context,page,dialog=null,lastFrame=null,lastView=null,queue=Promise.resolve(),closed=false,revision=0,collecting=false,reader=null;
// 정부24 등본 열람 after the 청약홈 lookup (separate consent, separate PIN use).
let registry=null,registryDriver=null,collectedPages=null,verifiedAt=null;
const registryActive=()=>!!registry&&['login','form','sign','view'].includes(registry.phase());
const newRegistryDriver=()=>createFinancialDriver({current,waitForImages:async p=>{await waitForImages(p).catch(()=>p.waitForTimeout(500));},dialog:()=>null});
// While 집츄 is entering stored values, every input and keypad is painted over
// in screenshots, so neither the person's screen stream nor any saved frame
// ever carries a resident number, PIN, phone number or name typed by 집츄.
let secretUntil=0;
const secretFields='input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]),.password_input_group,.keypad_area,.dv_transkey_div2,.transkey_div,[data-tk-kbdType]';
const loadingImages=new WeakMap();
function allowedURL(raw){try{const u=new URL(raw);return u.protocol==='https:'&&(allowed.has(u.hostname)||u.hostname.endsWith('.yeskey.or.kr'));}catch{return false;}}
function writableURL(raw){try{const u=new URL(raw);return u.hostname.endsWith('.yeskey.or.kr')||(u.hostname==='www.applyhome.co.kr'&&(/^\/co\/coz\//.test(u.pathname)||/^\/sign\//.test(u.pathname)||u.pathname==='/transkeyServlet.do'));}catch{return false;}}
function attach(p){
 if(loadingImages.has(p))return;
 const pending=new Set();loadingImages.set(p,pending);
 p.on('request',r=>{if(r.resourceType()==='image')pending.add(r);});
 p.on('requestfinished',r=>pending.delete(r));
 p.on('requestfailed',r=>pending.delete(r));
 // During 정부24 the registry reader answers its own dialogs (열람 신청 only).
 p.on('dialog',d=>{if(registryActive())return;dialog=d;revision++;});
 p.on('framenavigated',f=>{if(f===p.mainFrame()){revision++;lastFrame=null;}});
 p.on('close',()=>{revision++;lastFrame=null;});
}
function current(){const pages=context.pages().filter(p=>!p.isClosed());return pages.at(-1)??page;}
async function waitForImages(p){
 // The official keypad paints its randomized digits as a delayed CSS image.
 // Await that existing request; fetching its URL again could change the mapping.
 const deadline=Date.now()+5000;
 while(loadingImages.get(p)?.size&&Date.now()<deadline)await new Promise(r=>setTimeout(r,50));
 if(loadingImages.get(p)?.size)throw new Error('authentication_images_loading');
 await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
}
async function focusedInput(){
 // Certificate providers can focus inputs inside a cross-origin iframe.
 // Inspect only field metadata; entered values never leave the browser here.
 for(const frame of page.frames()){
  const input=await frame.evaluate(()=>{
   if(!document.hasFocus())return null;
   const e=document.activeElement;
   if(!e||!['INPUT','TEXTAREA'].includes(e.tagName)||(e.tagName==='INPUT'&&!['text','tel','password','number','email','search','url'].includes(e.type)))return null;
   return {label:e.getAttribute('aria-label')||e.getAttribute('placeholder')||'입력',secure:e.type==='password',keyboard:e.type==='tel'||e.inputMode==='numeric'?'number':'text',virtualKeyboard:e.hasAttribute('data-tk-kbdType'),editable:!e.readOnly&&!e.disabled};
  }).catch(()=>null);
  if(input)return input;
 }
 return null;
}
async function capture(){
 if(closed)return {status:'closed'};
 if(dialog&&lastView)return {...lastView,dialog:{type:dialog.type(),message:dialog.message()}};
 page=current();
 await waitForImages(page);
 const mask=Date.now()<secretUntil?page.frames().map(f=>f.locator(secretFields)):[];
 const jpg=await page.screenshot({type:'jpeg',quality:82,caret:'hide',timeout:5000,mask,maskColor:'#1d2433'});
 const fingerprint=createHash('sha256').update(jpg).update(page.url()).update(String(revision)).digest('hex');
 if(!lastFrame||lastFrame.fingerprint!==fingerprint)lastFrame={id:randomUUID(),fingerprint,at:Date.now(),url:page.url()};
 const input=await focusedInput();
 lastView={status:'awaiting_user',frameId:lastFrame.id,image:jpg.toString('base64'),width:390,height:760,host:new URL(page.url()).hostname,input,dialog:null};
 return lastView;
}
async function verified(){
 // Use the protected restrictions route observed in the official navigation.
 // Bank-account lookup has an additional bank/service-hours gate.
 // A login callback, client flag or the user's "done" tap is insufficient.
 if(dialog)return false;
 const response=await context.request.get(account,{timeout:30000});
 if(response.status()!==200)throw new Error('verification_unavailable');
 const path=new URL(response.url()).pathname;
 if(path==='/co/coz/selectComplexLoginView.do')return false;
 if(path!=='/co/cob/selectSubscrptLmttCnList.do')throw new Error('verification_unavailable');
 const html=await response.text();
 const title=html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]??'';
 if(/(?:id=["'](?:alogintab3|jumin_1_3)["'])|error\.reqst\.session/.test(html))return false;
 if(/청약제한사항/.test(title)&&/>\s*로그아웃\s*</.test(html))return true;
 throw new Error('verification_unavailable');

}
// Read the consented qualification pages in this same browser right after a
// verified login. 청약홈 sessions do not survive a move to another VM, so the
// read-only lookup must happen where the login happened. Fixed URLs, GET only.
async function collectQualification(){
 const sources=config.collect?.sources??[];
 if(!sources.length||!config.collect.binding)return null;
 reader=createQualificationReader({context,sources,interact:!!config.collect.interact,agent:config.collect.agent??null});
 collecting=true;const pages=[];
 try{for(const source of sources)pages.push(await reader.read(source));}
 finally{collecting=false;}
 return pages;
}
function sealEvidence(pages,registryResult){
 if(!pages||!config.collect?.binding)return null;
 return sealBytes(Buffer.from(JSON.stringify({pages,...(registryResult?{registry:registryResult}:{})})),resultKey,config.collect.binding);
}
async function act(command){
 if(closed)return {status:'closed'};
 if(command.action==='view')return capture();
 if(command.action==='cancel'){closed=true;await context.close();await rm(root+'/profile',{recursive:true,force:true});key.fill(0);return {status:'cancelled'};}
 if(command.action==='verify'){
  let registryResult=null;
  if(registry&&['login','sign'].includes(registry.phase())){
   // Waiting on the 정부24 금융인증서 login, then on the 신청 전자서명 (the
   // server supplies the PIN for each as its own recorded use). Give up after
   // the budget and finish the 청약홈 result without it.
   const before=registry.phase();
   const r=await registry.advance();
   if(r==='waiting'||r==='sign'){
    // The signature gets a fresh driver: one PIN attempt per window.
    if(registry.phase()==='sign'&&before!=='sign')registryDriver=newRegistryDriver();
    return {...await capture(),verification:'registry_required',registryStep:registry.phase()==='sign'?'sign':'login'};
   }
   registryResult={status:r==='done'?'done':'failed',diagnostic:{...registry.diagnostic(),...(r==='done'?{}:{where:await registry.where()})},capture:registry.viewer()};
   await registry.close();
  }else{
   if(!await verified())return {...await capture(),verification:'authentication_required'};
   verifiedAt=new Date().toISOString();
   try{collectedPages=await collectQualification();}catch{collectedPages=null;}
   if(collectedPages&&config.collect?.registry){
    registry=createRegistryReader({context,agent:config.collect.agent??config.loginAgent??null,place:typeof config.collect.registry==='object'?config.collect.registry:null});
    // The registry reader answers 정부24 dialogs itself; a dialog left from the
    // 청약홈 lookup pages must not read as a screen for the person. Images on
    // 정부24 pages can stay pending; the keypad check itself waits for the digits.
    dialog=null;
    registryDriver=newRegistryDriver();
    try{await registry.start();return {...await capture(),verification:'registry_required',registryStep:'login'};}
    catch{registryResult={status:'failed',diagnostic:registry.diagnostic(),capture:null};}
   }
  }
  let evidence=null,stage='collect';
  // Every step after a verified login ends in a result file: a failure names
  // its stage (no page content or values) instead of leaving a closed browser
  // with nothing for the server to read.
  try{
   try{evidence=sealEvidence(collectedPages,registryResult);}catch{evidence=null;}
   stage='cookies';await saveSessionCookies(root+'/profile',await context.cookies()).catch(()=>{});
   stage='close';closed=true;await context.close().catch(()=>{});
   stage='profile';
   let profile;
   try{profile=await collectProfile(root+'/profile');}
   catch{stage='profile_minimal';profile=await collectProfile(root+'/profile',{minimal:true});}
   stage='encrypt';const encrypted=encryptProfile(profile,config.userId,key);
   stage='write';
   await writeFile(root+'/profile.enc',encrypted,{mode:0o600});
   if(evidence)await writeFile(root+'/qualification.enc',evidence,{mode:0o600});
   await writeFile(root+'/result.json',JSON.stringify({status:'connected',verifiedAt,profileSha256:createHash('sha256').update(encrypted).digest('hex'),...(evidence?{qualificationSha256:createHash('sha256').update(evidence).digest('hex')}:{})}),{mode:0o600});
  }catch(error){
   closed=true;
   const code=String(error?.code??error?.message??'error').replace(/[^A-Za-z0-9 _.:-]/g,'').slice(0,60);
   await writeFile(root+'/result.json',JSON.stringify({status:'failed',stage,error:code}),{mode:0o600}).catch(()=>{});
   await rm(root+'/profile',{recursive:true,force:true});key.fill(0);return {status:'closed'};
  }
  await rm(root+'/profile',{recursive:true,force:true});key.fill(0);return {status:'connected'};
 }
 if(!lastFrame||command.frameId!==lastFrame.id)return {...await capture(),conflict:'screen_changed'};
 if(dialog){
  if(command.action!=='dialog')return {...await capture(),conflict:'dialog_open'};
  const d=dialog;dialog=null;
  if(command.accept===true)await d.accept();else await d.dismiss();
  revision++;await new Promise(r=>setTimeout(r,200));return capture();
 }
 // Exact frame comparison protects randomized security keypad taps.
 const old=lastFrame.id;await capture();
 if(lastFrame.id!==old)return {...await capture(),conflict:'screen_changed'};
 if(command.action==='registryChoice'){
  if(!registryActive()||page!==current())throw new Error('invalid_action');
  await registry.chooseField(command.field,page);
 }else if(command.action==='tap'){
  if(!Number.isFinite(command.x)||!Number.isFinite(command.y)||command.x<0||command.x>=390||command.y<0||command.y>=760)throw new Error('invalid_action');
  await page.mouse.click(command.x,command.y);
 }else if(command.action==='scroll'){
  if(!Number.isFinite(command.delta)||Math.abs(command.delta)>700)throw new Error('invalid_action');
  await page.mouse.wheel(0,command.delta);
 }else if(command.action==='type'){
  if(typeof command.text!=='string'||command.text.length>256)throw new Error('invalid_action');
  const input=await focusedInput();
  if(!input?.editable||input.virtualKeyboard)throw new Error('use_official_keyboard');
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText(command.text);
 }else if(command.action==='key'){
  if(['ArrowDown','ArrowUp'].includes(command.key)){
   if(!registryActive()||new URL(page.url()).origin!=='https://plus.gov.kr'||!await page.evaluate(()=>document.activeElement?.matches('select:enabled')))throw new Error('invalid_action');
  }else if(!['Backspace','Tab','Enter','Escape'].includes(command.key))throw new Error('invalid_action');
  await page.keyboard.press(command.key);
 }else throw new Error('invalid_action');
 revision++;lastFrame=null;await new Promise(r=>setTimeout(r,200));return capture();
}
const driver=createFinancialDriver({current,waitForImages,dialog:()=>dialog});
// Unknown screens before the PIN attempt go to the login agent for one bounded
// click; the fixed driver runs again on the next step. Credentials never reach it.
const assistant=config.loginAgent?createLoginAgent({current,agent:config.loginAgent,dialog:()=>dialog,answerDialog:async accept=>{const d=dialog;dialog=null;revision++;if(accept)await d.accept();else await d.dismiss();await new Promise(r=>setTimeout(r,300));}}):null;
// Screen check without any secret: the server decrypts only after {need}.
// A reason the 금융인증 screen itself gave ends the try. The login agent must not
// click that popup away: it did, and the reason was lost (sms_no_reply_screen, 2026-12-23).
const refused=r=>r.reason==='cloud_connection'&&['certificate_not_found','existing_member','identity_mismatch','macro_wait','code_expired','provider_error','contact_rejected','sms_no_reply_screen'].includes(r.detail);
const activeDriver=()=>registryActive()&&registryDriver?registryDriver:driver;
async function inspect(){
 const r=await activeDriver().inspect().catch(()=>({status:'waiting',pinAttempted:false,reason:'unsupported_screen'}));
 if(r.need)return {need:true};
 if(assistant&&!registryActive()&&r.status==='waiting'&&!r.pinAttempted&&!refused(r)&&['unsupported_screen','cloud_connection'].includes(r.reason)){
  const outcome=await assistant.step().catch(()=>'error');
  if(outcome==='acted')return {status:'progress',pinAttempted:false};
 }
 return r;
}
async function automate(credentials){
 secretUntil=Date.now()+180000;
 const result=await activeDriver()(credentials);
 if(assistant&&!registryActive()&&result.status==='waiting'&&!result.pinAttempted&&!refused(result)&&['unsupported_screen','cloud_connection'].includes(result.reason)){
  const outcome=await assistant.step().catch(()=>'error');
  if(outcome==='acted')return {status:'progress',pinAttempted:false};
 }
 return result;
}
try{
 if(config.restore){const bytes=await readFile(root+'/restore.enc');await restoreProfile(root+'/profile',decryptProfile(bytes,config.userId,key));await rm(root+'/restore.enc');}
 else await mkdir(root+'/profile',{mode:0o700});
 context=await pw.launchPersistentContext(root+'/profile',{executablePath:await chromium.executablePath(),headless:true,args:['--no-sandbox','--disable-blink-features=AutomationControlled','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader',...(process.env.ZIPCHU_PROXY?['--proxy-server='+process.env.ZIPCHU_PROXY,'--force-webrtc-ip-handling-policy=disable_non_proxied_udp']:[])],viewport:{width:390,height:760},locale:'ko-KR',timezoneId:'Asia/Seoul',acceptDownloads:false,serviceWorkers:'block'});
 const savedCookies=await loadSessionCookies(root+'/profile');
 if(savedCookies.length)await context.addCookies(savedCookies);
 await context.route('**/*',route=>{
  const request=route.request();
  // Qualification reads: fixed source pages and their own read step only.
  if(collecting)return reader?.allows(request)?route.continue():route.abort('blockedbyclient');
  // 정부24 등본 열람: gov.kr and the 금융인증서 window only.
  if(registryActive())return registry.allows(request)?route.continue():route.abort('blockedbyclient');
  if(!allowedURL(request.url())||(!['GET','HEAD','OPTIONS'].includes(request.method())&&!writableURL(request.url())))return route.abort('blockedbyclient');
  // During authentication, navigation stays in login/provider/account surfaces.
  if(request.isNavigationRequest()&&!request.frame().parentFrame()&&new URL(request.url()).hostname==='www.applyhome.co.kr'&&!/^\/(co\/co[azb]\/|sign\/)/.test(new URL(request.url()).pathname))return route.abort('blockedbyclient');
  return route.continue();
 });
 context.on('page',attach);page=context.pages()[0];attach(page);
 await page.goto(login,{waitUntil:'domcontentloaded',timeout:60000});
 if(await page.locator('#alogintab3').count())await page.locator('#alogintab3').click();
 const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
  const supplied=createHash('sha256').update(req.headers.authorization??'').digest();
  if(!timingSafeEqual(supplied,secretHash)){res.writeHead(401);res.end('{"error":"unauthorized"}');return;}
  if(!['/control','/automation','/inspect'].includes(req.url)||req.method!=='POST'){res.writeHead(404);res.end('{"error":"not_found"}');return;}
  let length=0,raw='';
  try{
   for await(const chunk of req){length+=chunk.length;if(length>8192)throw new Error('invalid_action');raw+=chunk.toString();}
   const input=JSON.parse(raw);raw='';
   const pending=queue.then(async()=>{
    if(req.url==='/control')return act(input);
    if(req.url==='/inspect')return closed?{status:'blocked',pinAttempted:false,reason:'outcome_unknown'}:inspect();
    if(closed)return {status:'blocked',pinAttempted:false,reason:'outcome_unknown'};
    try{return await automate(input);}finally{input.pin='';input.residentNumber='';input.phone='';input.name='';}
   });queue=pending.catch(()=>{});
   const result=await pending;res.end(JSON.stringify(result));
  }catch{res.writeHead(400);res.end('{"error":"authentication_action_failed"}');}
 });
 server.listen(Number(process.env.PORT||3000),process.env.ZIPCHU_ROOT?'127.0.0.1':'0.0.0.0');
 await writeFile(root+'/ready.json',JSON.stringify({ready:true}),{mode:0o600});
 process.on('SIGTERM',async()=>{server.close();await context.close().catch(()=>{});process.exit(0);});
}catch{
 await writeFile(root+'/ready.json',JSON.stringify({ready:false,error:'authentication_browser_start_failed'}),{mode:0o600});
 if(context)await context.close().catch(()=>{});process.exitCode=1;
}
`;
