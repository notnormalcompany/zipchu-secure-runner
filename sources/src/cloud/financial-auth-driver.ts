// Runs only inside the owner's isolated browser. No model, OCR, SDK hooking,
// arbitrary JavaScript from a caller, or plaintext credential persistence.
// Selectors were observed in ApplyHome and the official 2026-09-28 YesKey UI.
export const financialAuthDriver=String.raw`
export function createFinancialDriver({current,waitForImages,dialog,budget=35000}){
 let loginSubmitted=false,pinAttempted=false,pinAt=0,certificateSelected=false,autoConnectionSet=false,smsChosen=false,refusal=null;
 const filled=new Set();
 const reply=(status,reason,code,detail)=>({status,pinAttempted,...(reason?{reason}:{}),...(code?{code}:{}),...(detail?{detail}:{})});
 // Where a first cloud connection stopped (fixed words, never a value).
 const cloud=detail=>reply('waiting','cloud_connection',undefined,detail);
 // What the provider says in a popup over the form (texts from fincert-ui.js, read
 // 2026-12-23). Each one ends this try: the popup is never confirmed here, because
 // "가입된 내역이 있습니다 … 계속 진행하시면 이전 가입정보 및 인증서가 삭제됩니다" is
 // confirmed by the same button. The first one seen is kept, so the true reason
 // survives a popup that goes away.
 const refusals=[
  ['certificate_not_found',/휴대폰번호를 다시 확인해\s*주세요/],
  ['existing_member',/가입된 내역이 있습니다|이전 가입정보 및 인증서가 삭제/],
  ['identity_mismatch',/인증서 신청자 정보와 일치\s*하지 않습니다/],
  ['macro_wait',/매크로 방지를 위해/],
  ['code_expired',/입력시간이 초과/],
  ['provider_error',/(클라우드 연결|인증) 중 오류가 발생/],
  ['contact_rejected',/올바르게 입력|맞지 않습니다|해외전화번호/],
 ];
 async function unique(locator){return await locator.count()===1&&await locator.isVisible();}
 // First 금융인증 cloud connection, read from fincert-ui.js and checked on the
 // live 4user.yeskey.or.kr screen (2026-11-22): one form whose input packs
 // appear in turn and stay visible — 휴대폰번호 #CLOUD_ID_2, 생년월일
 // #CLOUD_ID_3 ("1990/01/01"), 이름 #CLOUD_ID_1 — then the 문자인증 button,
 // then the reply code in .code_confirm_number. Each field is filled at most
 // once; a value 집츄 did not type is never overwritten; anything unexpected
 // returns to the person with the official screen.
 async function field(f,id,pattern){
  const byId=f.locator('#'+id+':visible');
  if(await byId.count()===1)return byId;
  const inputs=f.locator('input:visible');const hits=[];
  for(let i=0,n=await inputs.count();i<n;i++){
   const e=inputs.nth(i);
   const meta=await e.evaluate(el=>[el.type,el.placeholder,el.getAttribute('aria-label'),el.title,el.name,el.id,(el.id&&document.querySelector('label[for="'+CSS.escape(el.id)+'"]')?.innerText)||el.closest('label')?.innerText||''].join(' ')).catch(()=>'');
   if(/^(checkbox|radio|hidden|password|submit|button)\b/.test(meta))continue;
   if(pattern.test(meta))hits.push(e);
  }
  return hits.length===1?hits[0]:null;
 }
 async function button(f,pattern){const b=f.locator('button:visible,[role="button"]:visible,a:visible').filter({hasText:pattern});return await b.count()===1?b:null;}
 function birth(rn){const d=rn[6],century='1256'.includes(d)?'19':'3478'.includes(d)?'20':'18';return century+rn.slice(0,6);}
 async function cloudConnection(f,c){
  const text=(await f.locator('body').innerText({timeout:2000}).catch(()=>'')).replace(/\s+/g,' ');
  // A popup lies over the reply screen too (its time ran out), so it is read first.
  refusal??=refusals.find(([,seen])=>seen.test(text))?.[0]??null;
  if(refusal)return cloud(refusal);
  if(/답장해\s*주세요/.test(text)){
   const shown=f.locator('.code_confirm_number:visible');
   let code=null;
   for(let i=0,n=await shown.count();i<n&&!code;i++)code=(await shown.nth(i).innerText().catch(()=>'')).replace(/\D/g,'')||null;
   code??=text.match(/답장해\s*주세요\s*(?:[^0-9]{0,40}?)(\d{2,4})(?!\d)/)?.[1]??null;
   return code&&/^\d{2,4}$/.test(code)?reply('waiting','sms_reply',code):cloud('reply_code_missing');
  }
  const steps=[['phone','CLOUD_ID_2',/휴대폰/,()=>c.phone],['birth','CLOUD_ID_3',/생년월일/,()=>birth(c.residentNumber)],['name','CLOUD_ID_1',/이름/,()=>c.name]];
  let acted=false,seen=false;
  for(const [key,id,pattern,value] of steps){
   const input=await field(f,id,pattern);if(!input)continue;
   seen=true;
   const current=await input.inputValue();
   if(current){if(filled.has(key))continue;return reply('waiting','user_input');}
   if(filled.has(key))return cloud('field_emptied:'+key);
   if(!c)return {need:'cloud',frame:f};
   filled.add(key);acted=true;
   await input.fill(value(),{timeout:2000});
   break;
  }
  if(!seen)return null;
  // Live screen (verified 2026-11-22 on 4user.yeskey.or.kr): phone and birth
  // date advance by themselves once complete; on the name step the
  // .btn_confirm button *is* "문자인증", which sends the text. Press it once,
  // only after 집츄 filled the name in this same step, and report at once.
  if(!smsChosen&&filled.has('name')){
   const sms=await button(f,/^\s*문자\s*인증\s*$/);
   if(sms){await autoConnection(f);smsChosen=true;await sms.click({timeout:2000});return reply('progress');}
  }
  if(acted)return reply('progress');
  // Nothing left to type: a plain "다음" may still be needed on other layouts.
  const next=await button(f,/^\s*(다음|확인)\s*$/);
  if(next&&!smsChosen){await next.click({timeout:2000});return reply('progress');}
  return cloud(smsChosen?'sms_no_reply_screen':'no_next_step');
 }
 // "다음부터 본인인증 생략하기": set once under the stored connection consent;
 // a user's later manual change is never overwritten.
 async function autoConnection(f){
  if(autoConnectionSet)return;
  const label=f.locator('.auth_complete_box label[for="chk_01"]:visible');
  const checkbox=f.locator('.auth_complete_box input#chk_01[type="checkbox"]');
  if(await unique(label)&&await checkbox.count()===1&&/다음부터 본인인증 생략하기|자동\s*연결/.test(await label.innerText())){
   autoConnectionSet=true;if(!await checkbox.isChecked())await label.click({timeout:2000});
  }
 }
 async function pinDigit(frame,digit){
  const image=frame.locator('.keypad_area img[aria-label="'+digit+'"]:visible');
  if(await unique(image))return image;
  const button=frame.locator('.keypad_area [role="button"][aria-label="'+digit+'"]:visible');
  if(await unique(button))return button;
  throw new Error('unsupported_keypad');
 }
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 let contactMissing=false;
 // Waits (without any secret) until every keypad digit is painted once.
 async function keypadReady(check){
  const deadline=Date.now()+8000;
  for(;;){
   await waitForImages(current());
   try{await check();return true;}catch{}
   if(Date.now()>deadline)return false;
   await sleep(400);
  }
 }
 function shownProvider(p){return (async()=>{const out=[];for(const f of p.frames()){
  let host='';try{host=new URL(f.url()).hostname;}catch{}
  if(host!=='4user.yeskey.or.kr')continue;
  // Some sites (LH청약플러스) preload the 금융인증서 frame hidden on the login
  // page; only a frame that is actually shown counts.
  const shown=f===p.mainFrame()?true:await f.frameElement().then(e=>e.isVisible()).catch(()=>true);
  if(shown)out.push(f);
 }return out;})();}
 const loginPages=[
  // Login screens that take a resident number before the 금융인증서 window.
  // 청약홈 was observed first; LH청약플러스 on 2026-11-22 (same TransKey vendor,
  // digits as aria-label links instead of images).
  {origin:'https://www.applyhome.co.kr',path:'/co/coz/selectComplexLoginView.do',front:'#jumin_1_3',back:'#jumin_2_3',submit:'#yeskey'},
  {origin:'https://apply.lh.or.kr',path:'/lhapply/apply/lo/login/inLoginPage.do',tab:'a:is(.cert1,[data-cert="1"])',front:'#cert1_type0_num0',back:'#cert1_type0_num1',submit:'#btn_fincert'},
  // SH 인터넷청약 and GH 주택청약센터 (observed 2026-11-22): plain password
  // fields for the back digits, typed only by this driver.
  {origin:'https://www.i-sh.co.kr',path:'/app/lay2/program/S48T1451C1452/m_56/appNoti/appNotiUser_login.do',tab:'a.tabs-a2',front:'#ssnFrontFin',back:'#ssnBackFin',submit:'nearest:a.loginbtn'},
  {origin:'https://apply.gh.or.kr',path:'/login/fincCertLogin.do',front:'#rrn201',back:'#rrn202',submit:'#btnFincCertLogin'},
  // 정부24 비회원 로그인 (금융인증서), observed 2026-12-10: name and the whole
  // number as plain fields. The member login needs a one-time certificate
  // registration on 정부24 itself; this one does not.
  {origin:'https://plus.gov.kr',path:'/login/nonMbLoginRrno',name:'#userNm',front:'#rrno1',back:'#rrno2',submit:'button:visible:has-text("금융인증서 로그인")'},
 ];
 const transKeyDigit=(p,d)=>p.locator('.dv_transkey_div2 img[alt="'+d+'"]:visible, a.dv_transkey_div2[aria-label="'+d+'"]:visible');
 // Reads the screen and does every step that needs no secret (tabs, the one
 // certificate card, the auto-connection checkbox, opening the keypad). It
 // answers {need} only when the very next action needs the PIN or resident
 // number AND everything it will touch is ready, so the secret is decrypted
 // once per screen and never for a screen that is still loading.
 async function inspect(){
  const p=current();
  const d=dialog();
  if(d){
   const rejected=/비밀번호.*(일치|틀|오류|실패)|PIN.*(incorrect|invalid)/i.test(d.message());
   if(pinAttempted&&!rejected&&Date.now()-pinAt<30000)return reply('progress');
   return reply(pinAttempted?'blocked':'waiting',pinAttempted?(rejected?'pin_rejected':'outcome_unknown'):'unsupported_screen');
  }
  const providerFrames=await shownProvider(p);
  if(pinAttempted){
   for(const f of providerFrames){
    const content=await f.locator('body').innerText({timeout:2000}).catch(()=>'');
    if(/비밀번호[\s\S]{0,60}(일치하지|일치 하지|틀렸|오류|실패)/.test(content))return reply('blocked','pin_rejected');
   }
   return Date.now()-pinAt<30000?reply('progress'):reply('blocked','outcome_unknown');
  }
  for(const f of providerFrames){
   // The official cloud connection screen calls this "skip identity
   // verification next time". Set it once under the stored connection consent;
   // a user's later manual change is never overwritten.
   await autoConnection(f);
   const group=f.locator('.password_input_group:visible');
   if(await unique(group)){
    const title=f.locator('.password_title_area .order_title:visible');
    if(!await unique(title)||(await title.innerText()).replace(/\s+/g,'')!=='비밀번호를입력해주세요')return reply('waiting','unsupported_screen');
    if(await group.locator('.pw_box').count()!==6)return reply('waiting','unsupported_screen');
    if(await group.locator('.pw_box.active').count()){
     // Right after it opens the pad can show filled boxes for a moment (seen
     // live on 청약홈, 2026-11-23); only a lasting partial entry is the person's.
     let cleared=false;
     for(let i=0;i<10&&!cleared;i++){await sleep(300);cleared=!await group.locator('.pw_box.active').count();}
     if(!cleared)return reply('waiting','user_input');
    }
    // All ten targets must be on screen before the one permitted PIN attempt.
    if(!await keypadReady(async()=>{for(const digit of '0123456789')await pinDigit(f,digit);}))return reply('waiting','unsupported_screen');
    return {need:'pin',frame:f};
   }
   const cards=f.locator('.card_basic .card_title [role="button"]:visible');
   if(await cards.count()){
    // Never silently choose between multiple certificates.
    if(await cards.count()!==1)return reply('waiting','certificate_selection');
    // Just chosen: the list stays on screen for a moment while the PIN pad
    // loads (seen live on 청약홈, 2026-11-23). Wait; never click it twice.
    if(certificateSelected)return reply('waiting','unsupported_screen');
    certificateSelected=true;await cards.click({timeout:2000});return reply('progress');
   }
   if(!contactMissing){const step=await cloudConnection(f,null);if(step)return step;}
   if(await f.locator('#__fincert_root__').count())return cloud(contactMissing?'contact_missing':'unknown_form');
  }
  const u=new URL(p.url());
  const login=loginPages.find(l=>u.origin===l.origin&&u.pathname.replace(/\/$/,'')===l.path);
  if(!login)return reply('waiting','unsupported_screen');
  if(loginSubmitted)return reply('waiting','unsupported_screen');
  // Interact only once the login page's own scripts are ready: an early click
  // on a tab link with href="" navigates away instead of switching tabs.
  await p.waitForLoadState('load',{timeout:10000}).catch(()=>{});
  if(login.tab&&!await p.locator(login.front+':visible').count()){
   const tab=p.locator(login.tab+':visible');
   if(await unique(tab)){
    await tab.evaluate(e=>e.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}))&&undefined).catch(()=>{});
    await p.waitForTimeout(800);return reply('progress');
   }
  }
  const front=p.locator(login.front),back=p.locator(login.back);
  if(!await unique(front)||!await unique(back))return reply('waiting','unsupported_screen');
  // A manual edit takes precedence. Never clear or append to a partial input.
  if(await front.inputValue()||await back.inputValue())return reply('waiting','user_input');
  const plain=!await back.evaluate(e=>e.readOnly||e.hasAttribute('data-tk-kbdtype')||e.hasAttribute('data-tk-kbdType')).catch(()=>true);
  if(!plain){
   // Open the official keypad and wait for all ten painted digits first.
   if(!await transKeyDigit(p,'0').count())await back.click({timeout:2000}).catch(()=>{});
   if(!await keypadReady(async()=>{for(const d of '0123456789')if(!await unique(transKeyDigit(p,d)))throw new Error('unsupported_keypad');}))return reply('waiting','unsupported_screen');
  }
  return {need:'login',login,plain};
 }
 // The one action that uses the secret, on a screen inspect() just checked.
 async function act(target,c){
  const p=current();
  if(target.need==='pin'){
   pinAttempted=true;pinAt=Date.now();
   try{for(const digit of c.pin){await (await pinDigit(target.frame,digit)).click({timeout:2000});}}
   catch{return reply('blocked','outcome_unknown');}
   return reply('progress');
  }
  if(target.need==='cloud'){
   if(!c.phone||!c.name){contactMissing=true;return cloud('contact_missing');}
   return await cloudConnection(target.frame,c)??cloud('form_gone');
  }
  const {login,plain}=target;
  const front=p.locator(login.front),back=p.locator(login.back);
  loginSubmitted=true;
  const submitButton=login.submit.startsWith('nearest:')
   ?front.locator('xpath=ancestor::*[.//a[contains(@class,"loginbtn")]][1]').locator(login.submit.slice(8)+':visible').first()
   :p.locator(login.submit);
  let typed=false;
  try{
   if(login.name){if(!c.name)return reply('waiting','unsupported_screen');await p.locator(login.name).fill(c.name,{timeout:2000});}
   await front.fill(c.residentNumber.slice(0,6),{timeout:2000});
   if(plain)await back.fill(c.residentNumber.slice(6),{timeout:2000});
   else{
    if(!await transKeyDigit(p,'0').count())await back.click({timeout:2000});
    for(const d of c.residentNumber.slice(6))await transKeyDigit(p,d).click({timeout:2000});
    const done=p.locator('.dv_transkey_div2 img[alt="확인"]:visible, [class*=transkey] [aria-label="확인"]:visible, [class*=transkey] [aria-label="입력완료"]:visible');
    if(await unique(done))await done.click({timeout:2000});
   }
   typed=true;
   await submitButton.click({timeout:2000});
  }catch{
   // Once the number is in, a login button that is already busy opening the
   // 금융인증서 window (seen live on 청약홈, 2026-11-23) is not a failure: keep
   // going to the PIN with this same use instead of asking for the secret again.
   if(!typed)return reply('waiting','unsupported_screen');
  }
  return reply('progress');
 }
 const transient=r=>!refusal&&(r.status==='progress'||(r.status==='waiting'&&['unsupported_screen','cloud_connection'].includes(r.reason)));
 // One decrypted secret carries the whole sign-in: resident number → the
 // 금융인증서 window → cloud-connection fields → PIN, waiting between screens.
 // Returns once the PIN is in (with its quick outcome), or at a screen that
 // needs the person, or after the time budget.
 const run=async credentials=>{
  if(!/^\d{6}[1-8]\d{6}$/.test(credentials.residentNumber)||!/^\d{6}$/.test(credentials.pin))throw new Error('invalid_credentials');
  const deadline=Date.now()+budget;let acted=false,settling=0;
  for(;;){
   const r=await inspect().catch(()=>reply('waiting','unsupported_screen'));
   // Nothing to type yet: report at once (the caller decrypted for nothing,
   // which inspect() before decrypting is there to prevent).
   if(!acted&&(pinAttempted||(!r.need&&r.status!=='progress')))return r.need?reply('waiting','unsupported_screen'):r;
   if(r.need){
    const out=await act(r,credentials);acted=true;
    if(r.need==='pin'){
     if(out.status!=='progress')return out;
     // Quick outcome: a wrong PIN is reported now, under this same use record.
     const until=Date.now()+Math.min(12000,Math.max(3000,deadline-Date.now()));
     while(Date.now()<until){
      await sleep(800);
      const after=await inspect().catch(()=>reply('progress'));
      if(after.status==='blocked'&&after.reason==='pin_rejected')return after;
      if(!(await shownProvider(current())).length)break;
     }
     return reply('progress');
    }
    // A screen still loading or a passing cloud-connection form (auto
    // connection fills it by itself, seen live on GH 2026-11-23) is waited out
    // with this same use; anything else goes back to the caller.
    if(out.status!=='progress'&&!transient(out))return out;
    settling=0;
   }else if(acted&&r.status==='waiting'&&['user_input','certificate_selection'].includes(r.reason)){
    // Right after 집츄 typed, provider screens pass through states that look
    // like a person's partial input or a certificate choice (seen live on
    // 청약홈 and SH, 2026-11-23). Only a state that lasts is reported, so the
    // same use continues to the PIN instead of a second decrypt.
    settling||=Date.now();
    if(Date.now()-settling>6000)return r;
   }else if(!transient(r))return r;
   else settling=0;
   if(Date.now()>deadline)return acted&&r.reason!=='cloud_connection'?reply('progress'):r;
   await sleep(700);
  }
 };
 // Same screen check without any secret, for callers deciding whether to
 // decrypt at all.
 run.inspect=async()=>{const r=await inspect();return r.need?{need:r.need}:r;};
 return run;
}
`;
