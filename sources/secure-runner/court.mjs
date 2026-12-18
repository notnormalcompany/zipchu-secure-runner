// Single-use, owner-requested issuance. No model, screenshots, raw DOM,
// browser controls, caller URLs, downloaded files or persisted session.
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';
import {readFile,writeFile,rm} from 'node:fs/promises';
import {decryptProfile,sealBytes} from './domain/browser-profile.ts';
import {restoreProfile,loadSessionCookies} from './cloud/browser-profile-files.ts';
import {createFinancialDriver} from './financial-driver.mjs';
import {chooseCourtOptions,readCourtRows} from './court-form.mjs';

const dir=process.env.ZIPCHU_ROOT;
const config=JSON.parse(await readFile(dir+'/config.json','utf8'));
await rm(dir+'/config.json');
const hash=s=>createHash('sha256').update(s).digest();
const secret=hash('Bearer '+config.controlSecret);
const origin='https://efamily.scourt.go.kr';
const entry=origin+'/pt/PtFrrpApplrInfoInqW.do?menuFg=02';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const path=dir+'/profile';
if(!config.controlSecret||!config.resultKey||config.request!=='self-general-masked-print'||!config.restore)throw Error('request');
const profile=decryptProfile(await readFile(dir+'/restore.enc'),config.userId,Buffer.from(config.dataKey,'base64'));
await restoreProfile(path,profile);
await rm(dir+'/restore.enc');
const context=await chromium.launchPersistentContext(path,{headless:true,locale:'ko-KR',timezoneId:'Asia/Seoul',
 viewport:{width:1366,height:900},acceptDownloads:false,serviceWorkers:'block',
 args:['--no-sandbox','--disable-dev-shm-usage','--proxy-server='+process.env.ZIPCHU_PROXY,'--force-webrtc-ip-handling-policy=disable_non_proxied_udp']});
await context.addCookies((await loadSessionCookies(path)).filter(c=>/(^|\.)yeskey\.or\.kr$/.test(c.domain)));
await context.route('**/*',route=>{
 const u=new URL(route.request().url());
 return u.origin===origin||u.origin==='https://sso.anyid.go.kr'||u.protocol==='https:'&&u.hostname.endsWith('.yeskey.or.kr')?route.continue():route.abort();
});
const page=context.pages()[0];
let phase='opening',submitted=false,alertKind=null,loginStarted=false,attempted=false,identity=null;
context.on('dialog',async d=>{
 const s=d.message();
 if(d.type()==='alert')alertKind=/추가정보|추가 정보/.test(s)?'extra_check':/주민등록번호/.test(s)?'identity_check':/보안프로그램|키보드/.test(s)?'security_module':'notice';
 else alertKind='confirmation_required';
 await d.dismiss().catch(()=>{});
});
const driver=createFinancialDriver({current:()=>page,dialog:()=>null,waitForImages:async()=>{},budget:25000});
function atLogin(){
 const u=new URL(page.url());
 return u.origin===origin&&u.pathname===new URL(entry).pathname&&u.searchParams.get('menuFg')==='02';
}
const waiting={status:'waiting',reason:'unsupported_screen',pinAttempted:false};
async function login(c){
 if(attempted||submitted||!c.name||!/^\d{13}$/.test(c.residentNumber))return waiting;
 if(!loginStarted){
  if(phase!=='credentials'||!atLogin()||!/^[가-힣]{2,20}$/.test(config.fatherName))return waiting;
  loginStarted=true;
  phase='identity';
  const form=page.locator('form#PtFrrpForm');
  if(!await form.locator('#noChk').isChecked())return waiting;
  await form.locator('#useAgreement').check({timeout:3000});
  await form.locator('#name').fill(c.name);
  await form.locator('#rrn1').fill(c.residentNumber.slice(0,6));
  await form.locator('#rrn2').fill(c.residentNumber.slice(6));
  await form.locator('#addInfoCd').selectOption({label:'부 성명'});
  await form.locator('#addNm').fill(config.fatherName);
  config.fatherName='';
  if(!atLogin()||!await form.locator('#useAgreement').isChecked()||
    !await form.locator('#rrn2').evaluate(e=>e.value.length===7))return waiting;
  identity={name:c.name,birth:('1256'.includes(c.residentNumber[6])?'19':'20')+c.residentNumber.slice(0,6)};
  phase='provider';
  await form.locator('#finCertSearch').click({timeout:5000});
 }
 if(phase!=='provider')return waiting;
 for(let i=0;i<25;i++){
  const r=await driver.inspect();
  if(r.need||r.status==='progress'){
   const out=await driver(c);
   if(out.pinAttempted||out.status==='blocked'){attempted=true;phase=out.status==='blocked'?'blocked':'authenticated';}
   return out;
  }
  if(alertKind)return waiting;
  await sleep(400);
 }
 return waiting;
}
async function step(){
 if(!attempted||phase==='blocked'||phase==='failed')return {phase,alertKind,submitted};
 if(!submitted){
  if(new URL(page.url()).origin!==origin)return {phase:'origin'};
  const action=await chooseCourtOptions(page);
  if(!action.button)return {phase:action.phase,alertKind,submitted};
  // Latch before the only allowed request, including navigation timeouts.
  submitted=true;phase='requested';
  await action.button.click({timeout:5000});
  return {phase,submitted};
 }
 for(const p of context.pages())for(const f of p.frames()){
  if(!f.url().startsWith(origin+'/'))continue;
  const rows=await readCourtRows(f,identity).catch(()=>null);
  if(rows){
   const result={target:'본인',document:'가족관계증명서',variant:'일반',disclosure:'전부 비공개',rows};
   const enc=sealBytes(Buffer.from(JSON.stringify(result)),Buffer.from(config.resultKey,'base64'),'court:'+config.userId+':'+config.nonce);
   phase='verified';
   return {phase,submitted,evidence:enc.toString('base64')};
  }
 }
 const views=context.pages().filter(p=>p.url().startsWith(origin+'/'));
 const viewer=await Promise.all(views.map(p=>p.evaluate(()=>/발급번호|발급이력|증명서 출력|문서출력/.test(document.body.innerText)&&!!document.querySelector('canvas,embed[type="application/pdf"]')).catch(()=>false)));
 return {phase,submitted,alertKind,viewer:viewer.includes(true),windows:views.length};
}
let busy=false;
const server=createServer(async(req,res)=>{
 if(req.method!=='POST'||!timingSafeEqual(secret,hash(req.headers.authorization||''))||busy){res.writeHead(403);return res.end('{}');}
 busy=true;
 try{
  let raw='';for await(const part of req){raw+=part;if(raw.length>16384)throw Error();}
  const output=req.url==='/secret'?await login(JSON.parse(raw)):req.url==='/step'?await step():{};
  res.end(JSON.stringify(output));
 }catch{phase='failed';res.end(JSON.stringify(req.url==='/secret'?{...waiting,status:'blocked',reason:'outcome_unknown'}:{phase,submitted}));}
 finally{busy=false;}
});
page.setDefaultTimeout(6500);
let status=0;
const loginForm=page.locator('#PtFrrpForm #finCertSearch');
async function openForm(){
 const r=await page.goto(origin+'/index.jsp',{waitUntil:'domcontentloaded',timeout:35000});
 status=r?.status()??0;
 if(status!==200||new URL(page.url()).origin!==origin)return false;
 const family=page.locator('a:visible').filter({hasText:/^\s*가족관계\s*증명서\s*$/});
 await family.first().waitFor({timeout:12000});
 if(await family.count()!==1)return false;
 await family.click({timeout:10000});
 await page.waitForURL(u=>u.origin===origin&&u.pathname===new URL(entry).pathname,{waitUntil:'domcontentloaded',timeout:20000});
 // The first document immediately hands off to Any-ID and back.
 // Require a stable final form before granting a credential use.
 await sleep(7000);
 if(!atLogin())return false;
 await loginForm.waitFor({state:'visible',timeout:25000});
 return await loginForm.count()===1&&await page.locator('#PtFrrpForm #rrn2[type=password]').count()===1;
}
try{
 const ok=await openForm();
 if(!ok)throw Error('form');
 phase='credentials';
 server.listen(Number(process.env.PORT),'127.0.0.1',()=>writeFile(dir+'/ready.json','{"ready":true}'));
}catch(error){
 const code=String(error?.message).match(/net::ERR_[A-Z_]+/)?.[0]||'form';
 await writeFile(dir+'/ready.json',JSON.stringify({ready:false,status,code,expected:atLogin(),button:await loginForm.count().catch(()=>0),
   notice:alertKind,inputs:await page.locator('#PtFrrpForm input').count().catch(()=>0)}));
}
