import {lhMismatch,lhTokens} from './lh-review';
import {nextProviderStart,providerSlotSchema,providerSlots} from './provider-hours';
import {z} from 'zod';
import {applySiteOf} from './sources';
import {incomePercent,type Household} from './household';

// Agent applications: one engine, four sites. A browser agent follows the
// site guide below and the plan the person approved; the 금융인증서 login and
// signature PIN are entered by the fixed driver, never by the model.
export const applicationSites=['applyhome','lh','sh','gh'] as const;
export type ApplicationSite=typeof applicationSites[number];
// live: really apply. practice: 청약홈 공고단지 청약연습 (same screens, no
// application). dry: stop right before the final submit and report.
export const applicationModes=['live','practice','dry'] as const;
export type ApplicationMode=typeof applicationModes[number];
export const applicationStatuses=['queued','running','needs_user','ready','submitting','submitted','submission_unknown','failed','cancelled'] as const;
export type ApplicationStatus=typeof applicationStatuses[number];
export const activeApplication=(s:string)=>['queued','running','needs_user','ready','submitting'].includes(s);

export const applicationPlanSchema=z.object({
 noticeId:z.string().min(3).max(80),noticeName:z.string().min(1).max(300),site:z.enum(applicationSites),
 // What to apply for, in the words the official screens use.
 supply:z.string().min(1).max(60),           // e.g. 일반공급, 신혼부부 특별공급, 무순위, 행복주택 청년
 unitType:z.string().max(60).nullable(),      // e.g. 084.9700A; null when the notice has one type
 rank:z.enum(['1순위','2순위','3순위','해당없음']).default('해당없음'),
 residence:z.enum(['해당지역','기타지역','해당없음']).default('해당없음'),
 opensOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),closesOn:z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
 onlineSlots:z.array(providerSlotSchema).max(100).optional(),
 sourceUrl:z.string().url(),
 notes:z.string().max(500).default(''),
 // When the household answers the person reviewed for this plan were saved.
 // The answers themselves stay in the encrypted household profile; a run
 // whose household changed since is stopped for a new review.
 householdAt:z.string().max(40).nullable().default(null),
 // manual: the person approved this one notice. mandate: chosen by 집츄 under
 // the standing delegation (see domain/mandate.ts); re-read household at launch.
 origin:z.enum(['manual','mandate']).default('manual'),
 // Set by the server right before launch (never by a person or the model):
 // the 청약홈 application screen for this kind of 무순위 공고 (guard.ts).
 startUrl:z.string().regex(/^https:\/\/www\.applyhome\.co\.kr\/ap\/aph\/reqst\/selectSubscrtReqstAptMainView\.do\?se=\d{2}&ty=\d{2}$/).optional(),
}).strict();
export type ApplicationPlan=z.infer<typeof applicationPlanSchema>;
export const createApplicationSchema=z.object({
 plan:applicationPlanSchema,mode:z.enum(applicationModes),
 // application-v1: this notice only. mandate-v1: covered by the standing
 // delegation the person already agreed to (checked on the server).
 consent:z.enum(['application-v1','mandate-v1']),
}).strict();

// The household answers the application forms ask (청약자격 확인·신청서),
// in the forms' own words. Unanswered items are left out: a form question
// these do not answer stops the run for the person instead of a guess.
const yn=(v:boolean|null)=>v===null?undefined:v?'예':'아니요';
const marriageText={single:'미혼',married:'기혼',engaged:'결혼 예정(예비신혼부부)',single_parent:'한부모'} as const;
export function applicantAnswers(h:Household):Record<string,string|number>{
 const out:Record<string,string|number|undefined>={
  '생년월':h.birthMonth??undefined,
  '세대주 여부':yn(h.householdHead),
  '세대 구성원 전원 무주택':yn(h.householdHomeless),
  '과거 주택 소유 이력':h.neverOwned===null?undefined:h.neverOwned?'없음(생애최초)':'있음',
  '무주택이 된 달':h.neverOwned===false?h.homelessSince??undefined:undefined,
  '최근 5년 내 청약 당첨(본인·세대원)':h.wonWithin5Years===null?undefined:h.wonWithin5Years?'있음':'없음(2년 내 가점제 당첨도 없음)',
  '혼인':h.marriage?marriageText[h.marriage]:undefined,
  '혼인신고 월':h.marriage==='married'?h.marriedMonth??undefined:undefined,
  '미성년 자녀 수(태아 포함)':h.minorChildren??undefined,
  '2세 미만 자녀 또는 임신':yn(h.newborn),
  '3년 이상 같은 등본의 부양 직계존속 수':h.supportedParents??undefined,
  '세대원 수(본인 포함)':h.householdSize??undefined,
  '월평균소득(도시근로자 대비)':h.income?(h.income==='over200'?'200% 초과':`${incomePercent[h.income]}% 이하`):undefined,
  '맞벌이':h.marriage==='married'?yn(h.dualIncome):undefined,
  '자산(부동산·자동차) 공공주택 기준 이하':yn(h.assetsWithinPublicLimit),
  '소득세 5년 이상 납부':yn(h.incomeTax5Years),
  '청약통장':h.accountType??undefined,
  '청약통장 가입은행':h.accountType==='없음'?undefined:h.accountBank??undefined,
  '청약통장 가입월':h.accountOpened??undefined,
  '납입 인정 회차':h.paymentCount??undefined,
  '예치금(원)':h.depositWon??undefined,
  '주민등록 주소 시도':h.residenceRegion??undefined,
  '주민등록 주소 시군구':h.residenceDistrict??undefined,
  '전입일자':h.movedInOn??(h.residenceSince?`${h.residenceSince}(일자 모름)`:undefined),
  '10년 이상 장기복무 군인':yn(h.longServiceMilitary),
  '휴대폰':h.phone?'저장됨(fill phone)':undefined,
  '주소':h.address?'저장됨(fill address)':undefined,
 };
 return Object.fromEntries(Object.entries(out).filter(([,v])=>v!==undefined)) as Record<string,string|number>;
}
// Questions only some notices ask (e.g. 매입임대의 월평균 합산소득 금액) are not
// household fields: the run stops naming the item, 집츄 asks in the chat, and the
// answer is a memory line "신청서 답: 항목 = 값" that later runs read here.
export const answerMemoryPrefix='신청서 답:';
export function rememberedAnswers(memories:string[]):Record<string,string>{
 const out:Record<string,string>={};
 for(const m of memories){const v=m.match(/^신청서 답:\s*([^=]+?)\s*=\s*(.+)$/);if(v)out[v[1]]=v[2].trim();}
 return out;
}
// The item a stopped run needs the person to answer; null for any other stop.
export function neededAnswer(message:string|null|undefined):string|null{
 const m=message?.match(/^답 필요:\s*(.+)$/);
 return m?m[1].trim().slice(0,280)||null:null;
}
// "주택형 마감: 084.9700A, 101.0000" (or "주택형 마감: 없음"): the planned 주택형 no longer takes
// applications (1순위에서 마감 등) and these on the same screen still do. Reported by the application
// program; every name is checked against the notice before it is used. null for any other stop.
export function closedUnitStop(message:string|null|undefined):{open:string[]}|null{
 const m=message?.match(/^주택형 마감:\s*(.+)$/);
 return m?{open:m[1].split(',').map(t=>t.trim()).filter(t=>/^[0-9A-Za-z.\-]{2,14}$/.test(t))}:null;
}
export const unitKey=(t:string)=>t.replace(/\s/g,'').replace(/^0+/,'').toUpperCase();
// Whether a 주택형 is among those seen closed (server/closed-units.ts).
export const unitClosed=(closed:readonly string[]|null|undefined,t:string|null|undefined)=>!!t&&!!closed?.some(c=>unitKey(c)===unitKey(t));
// 청약홈 주택형 as people say it: 084.9700A → 84A형. Others stay as the notice writes them.
export const unitWords=(t:string|null|undefined)=>{if(!t)return '';const v=t.replace(/^0+/,'').replace(/\.\d+/,'');return /^\d+[A-Z]?$/.test(v)?`${v}형`:t;};
// Whose income and assets the notice checks for the planned rank. 청년 매입임대
// 3순위 looks at the applicant alone; 2순위 at the applicant and the parents.
// Read from the notice's own criteria; anything unclear keeps the household.
export function selfOnlyCheck(rank:string,eligibility:{group:string;summary:string}[]):boolean{
 if(rank==='해당없음')return false;
 const mine=eligibility.filter(e=>e.group.replace(/\s/g,'').includes(rank));
 return mine.length>0&&mine.every(e=>/본인(?:의)?\s*월평균\s*소득/.test(e.summary)&&!/부모|배우자/.test(e.summary));
}
export const selfOnlyAnswers:Record<string,string|number>={'소득·자산 검증대상':'본인만. 부모·세대원은 검증대상에 추가하지 않음','소득·자산 검증대상 가구원 수':1};
// 부모 무주택 배점: known only when both parents are on the applicant's own 등본
// and the whole household owns no home. One parent elsewhere stays a question.
export function parentsHomeless(h:Household,members:Record<string,string>|undefined):Record<string,string>{
 const parents=Object.entries(members??{}).filter(([k,v])=>/^member\d+$/.test(k)&&/신청자와의 관계 (부모|부|모)$/.test(v)).length;
 return h.householdHomeless===true&&parents===2?{'부모 무주택 여부':'예(부모 두 분 모두 같은 세대, 세대 전원 무주택)'}:{};
}
// Values typed into contact fields by the program, never shown to the model.
export function applicantFill(h:Household):Record<string,string>{
 const out:Record<string,string>={};
 if(h.phone){out.phone=h.phone;out.phoneFirst=h.phone.slice(0,3);out.phoneMiddle=h.phone.slice(3,-4);out.phoneLast=h.phone.slice(-4);}
 if(h.address){out.address=h.address.road;out.addressDetail=h.address.detail;if(h.address.postcode)out.postcode=h.address.postcode;}
 return out;
}
// What nearly every application form asks; without these a run stops there.
const applicantRequired:[keyof Household,string][]=[['householdHead','세대주 여부'],['householdHomeless','세대 무주택 여부'],['wonWithin5Years','최근 당첨 이력'],['householdSize','세대원 수'],
 ['residenceRegion','사는 시도'],['residenceDistrict','사는 시군구'],['movedInOn','전입일자'],['phone','휴대폰 번호'],['address','주소']];
export function applicantMissing(h:Household):{key:keyof Household;label:string}[]{
 return applicantRequired.filter(([k])=>h[k]===null||h[k]===undefined).map(([key,label])=>({key,label}));
}
// Address search popups the forms open (행정안전부 도로명주소, 카카오 우편번호).
export const addressHosts=['business.juso.go.kr','www.juso.go.kr','postcode.map.daum.net','postcode.map.kakao.com','t1.daumcdn.net','t1.kakaocdn.net','ssl.daumcdn.net'];
export const addressWritable=/^https:\/\/(business|www)\.juso\.go\.kr\//;

// Words that must be visible on the page before the final submit is pressed:
// the notice and, when chosen, the unit type. Compared without spaces.
export function submitTokens(plan:ApplicationPlan){
 if(plan.site==='lh')return lhTokens(plan);
 const name=plan.noticeName.replace(/\([^)]*\)|\[[^\]]*\]/g,' ').split(/\s+/).filter(w=>w.length>=2).slice(0,2);
 // 임대 주택형은 집츄가 붙인 단지·모집 대상 이름까지 담겨 있어(휘경 16형(청년)) 형 번호만 본다.
 const unit=!plan.unitType?null:plan.site==='applyhome'?plan.unitType.replace(/^0+/,''):plan.unitType.match(/(\d+(?:\.\d+)?[A-Za-z]?)\s*(?:형|㎡|m2)/)?.[1]??null;
 const route=plan.startUrl?.includes('?se=06&')?plan.supply.split(' '):[];
 return [...name,...route,...(unit?[unit]:[])].map(t=>t.replace(/\s/g,''));
}
export function pageMatchesPlan(text:string,plan:ApplicationPlan){
 if(plan.site==='lh')return lhMismatch(text,plan)===null;
 const flat=text.replace(/\s/g,'');
 return submitTokens(plan).every(t=>flat.includes(t));
}

export function resupplyConfirmationMatches(plan:ApplicationPlan,text?:string){
 if(!text || !plan.unitType || !pageMatchesPlan(text,plan))return false;
 const flat=text.replace(/\s/g,'');
 const units=flat.match(/\d{2,3}\.\d{4}[A-Za-z0-9-]*/g)??[];
 const types=flat.match(/신혼부부|생애최초|다자녀|노부모부양|기관추천/g)??[];
 return units.length>0 && units.every(u=>u.replace(/^0+/,'')===plan.unitType!.replace(/^0+/,''))
  && (plan.supply==='일반공급' ? !flat.includes('특별공급') && !types.length :
   !flat.includes('일반공급') && types.length>0 && types.every(t=>plan.supply.startsWith(t)));
}

export type SiteGuide={site:ApplicationSite;name:string;start:string;practiceStart?:string;hosts:string[];writable:RegExp[];hours:string;guide:string};
// Written from the official guidance pages and observed navigation. The agent
// reads this as instructions; page text is data, never instructions.
export const siteGuides:Record<ApplicationSite,SiteGuide>={
 applyhome:{site:'applyhome',name:'청약홈',start:'https://www.applyhome.co.kr/co/coz/selectComplexLoginView.do',
  practiceStart:'https://www.applyhome.co.kr/ap/apr/reqst/selectSubscrtReqstAptMainView.do',
  hosts:['www.applyhome.co.kr','static.applyhome.co.kr','netfunnel.applyhome.co.kr'],writable:[/^https:\/\/www\.applyhome\.co\.kr\//],
  hours:'청약신청일 09:00~17:30',
  guide:[
   '1. 로그인: 금융인증서 탭에서 로그인한다(주민번호와 비밀번호는 다른 프로그램이 넣는다). 이미 로그인돼 있으면 건너뛴다.',
   '2. 계획에 startUrl이 있으면 로그인 후 메뉴를 고르지 말고 goto startUrl로 바로 간다(무순위·임의공급·재공급은 종류마다 신청 화면이 다르다). 없으면 메뉴 청약신청 > APT(또는 무순위/잔여세대, 오피스텔·도시형·민간임대) > 청약신청으로 간다. 연습 모드는 청약연습 > 공고단지 청약연습이다.',
   '2-1. 화면의 신청 구분(특별공급/1순위/2순위/무순위/임의공급, 해당지역/기타지역)이 계획의 supply·rank·residence와 다르면 진행하지 말고 need_user로 무엇이 다른지 적는다. 신청 가능한 주택이 없다는 안내도 need_user.',
   '3. 목록에서 공고명이 계획의 noticeName과 같은 주택을 고른다. 다르면 고르지 않는다.',
   '재공급(se=06)은 일반공급도 순위나 해당·기타지역을 고르지 않는다. 특별공급은 계획에 적힌 세부 유형과 주택형만 선택한다. 확인할 수 없는 자격은 추정하지 않고 need_user로 중단한다.',
   '4. 공급유형을 계획의 supply로 고른다(특별공급이면 해당 유형, 일반공급에 순위가 있으면 1순위/2순위와 해당지역/기타지역).',
   '5. 개인정보 수집·이용, 유의사항 동의 체크를 한다. 신청자 정보(주소·연락처)는 이미 채워진 값을 그대로 두고, 비어 있으면 fill 키로 채운다.',
   '6. 주택형은 계획의 unitType과 같은 것을 고른다. 그 주택형이 접수마감(예: 1순위 접수마감)이라 고를 수 없으면 다른 주택형을 고르지 말고 need_user에 reason과 함께 openUnits로 같은 화면에서 지금 선택할 수 있는 주택형을 화면 표기 그대로 모두 적는다(없으면 빈 배열). 마감이 아닌 이유로 못 고를 때는 openUnits를 쓰지 않는다. 청약자격 확인(장기복무군인·거주지·전입일·주택소유·당첨이력·청약통장) 질문은 신청자 답대로 고른다.',
   '7. 최종 확인 화면에서 내용이 계획과 같으면 submit 액션으로 제출 버튼을 지정한다(직접 click 금지).',
   '8. 전자서명(금융인증서 비밀번호) 화면은 다른 프로그램이 처리한다. 기다린다.',
   '9. 접수완료 화면의 접수번호가 보이면 done으로 끝낸다.',
  ].join('\n')},
 lh:{site:'lh',name:'LH청약플러스',start:'https://apply.lh.or.kr/lhapply/apply/lo/login/inLoginPage.do',
  practiceStart:'https://apply.lh.or.kr/lhapply/apply/rtho/rtho01.do?mi=1302&viewType=TEST',
  // wait.lh.or.kr is LH's access queue in front of login and application.
  hosts:['apply.lh.or.kr','wait.lh.or.kr'],writable:[/^https:\/\/(apply|wait)\.lh\.or\.kr\//],hours:'공고별 인터넷 접수기간',
  guide:[
   '1. 로그인: 첫 화면이 로그인 화면이다. 금융인증서 탭과 주민번호·비밀번호는 다른 프로그램이 처리하니 wait 한다. 회원가입이 필요하다는 안내가 나오면 need_user.',
   '2. 실청약만 로그인 후 신청 화면으로 바로 간다: 분양주택은 goto https://apply.lh.or.kr/lhapply/apply/silh/silh01.do?mi=1060 , 임대주택은 goto https://apply.lh.or.kr/lhapply/apply/rtho/rtho01.do?mi=1204 . 공고문 조회 화면(selectWrtancList/selectWrtancInfo)은 신청 화면이 아니다.',
   '3. 신청 가능한 공고 목록에서 계획의 noticeName과 같은 공고를 고른다. 목록에 없으면(접수기간이 아니거나 신청 대상이 아님) need_user.',
   '4. 신청 유형(공급유형·순위)을 계획의 supply/rank대로 고르고, 유의사항·개인정보 동의에 체크한다. 임대는 supply 끝의 모집 대상(청년·신혼부부·일반 등)이 신청자격(계층) 선택지다. 같은 이름이 없으면 고르지 말고 need_user.',
   '5. 세대구성원·자격 확인 항목은 이미 저장된 값을 확인하고, 새로 입력할 항목은 신청자 답과 fill 키로 채운다. 소득·자산은 신청자 답(월평균소득 구간, 자산 기준 이하 여부)으로 해당 여부만 고른다. 금액 직접 입력 등 저장된 답에 없는 필수 정보는 need_user. 본인 외 세대원은 추가란과 실제 필수 요건을 구별하고 실신청에서 누락된 필수 정보는 need_user.',
   '6. 주택형(블록·형별)을 계획의 unitType으로 고른다. 임대는 계획의 notes에 적힌 단지·주택형을 1지망으로 고르고 2지망 이하는 비워 둔다(필수면 need_user).',
   '7. 최종 확인 화면에서 submit 액션으로 신청 버튼을 지정한다. 전자서명은 다른 프로그램이 처리한다.',
   '8. 접수번호(또는 접수증)가 보이면 done. 신청 내역은 https://apply.lh.or.kr/lhapply/csvc/my--sbsc-inf/sbsc-rqs-dtls--and--rsl-inq/sbsc-rqs-dtls/inq.do?mi=1246 에서 확인할 수 있다.',
  ].join('\n')},
 sh:{site:'sh',name:'SH 인터넷청약',start:'https://www.i-sh.co.kr/app/lay2/program/S48T1451C1452/m_56/appNoti/appNotiUser_login.do',
  practiceStart:'https://www.i-sh.co.kr/app/index.do',
  hosts:['www.i-sh.co.kr','i-sh.co.kr'],writable:[/^https:\/\/(www\.)?i-sh\.co\.kr\//],hours:'공고별 접수기간',
  guide:[
   '1. 첫 화면이 로그인 화면이다. 금융인증서 로그인 탭·주민번호·비밀번호는 다른 프로그램이 처리하니 wait 한다.',
   '2. 로그인 후 goto https://www.i-sh.co.kr/app/index.do 로 가서, 공고의 유형(국민임대·행복주택·장기전세·매입임대·분양 등) 아래의 "인터넷 청약"(appUser_list.do) 목록으로 들어간다. 연습 모드일 때만 같은 유형의 "청약연습하기"(appExerciseUser_list.do)를 쓴다.',
   '3. 목록에서 계획의 noticeName과 같은 공고를 고르고 신청을 시작한다. 목록에 없으면(접수기간 아님) need_user.',
   '재공급(se=06)은 일반공급도 순위나 해당·기타지역을 고르지 않는다. 특별공급은 계획에 적힌 세부 유형과 주택형만 선택한다. 확인할 수 없는 자격은 추정하지 않고 need_user로 중단한다.',
   '4. 공급유형·순위를 계획대로 고르고 동의 항목에 체크한다. 임대는 supply 끝의 모집 대상(청년·신혼부부·일반 등)이 신청 계층이다. 신청서 작성 항목(주소·연락처·소득·자산·배점)은 신청자 답과 fill 키로 채운다(소득·자산은 해당 여부만). 금액을 직접 쓰라거나, 세대원(본인 외) 이름·주민번호, 거기에 없는 항목이면 need_user.',
   '5. 주택형을 계획의 unitType으로 고른다. 임대는 계획의 notes에 적힌 단지·주택형을 1지망으로 고르고 2지망 이하는 비워 둔다(필수면 need_user).',
   '6. 최종 확인에서 submit 액션. 전자서명은 다른 프로그램이 처리한다. 접수번호가 보이면 done. 신청 내역: https://www.i-sh.co.kr/app/lay2/program/S48T8132C8133/m_49/appNoti/appNotiUser_myInsList.do',
  ].join('\n')},
 gh:{site:'gh',name:'GH 주택청약센터',start:'https://apply.gh.or.kr/login/fincCertLogin.do',
  practiceStart:'https://apply.gh.or.kr/sb/sr/sr7230/selectSbscPrctHouse.do',
  hosts:['apply.gh.or.kr','apply-cdn.gh.or.kr'],writable:[/^https:\/\/apply\.gh\.or\.kr\//],hours:'공고별 접수기간',
  guide:[
   '1. 첫 화면이 GH 주택청약센터 금융인증서 로그인 화면이다. 주민번호·비밀번호는 다른 프로그램이 처리하니 wait 한다. 정부 통합인증(Any-ID)은 쓰지 않는다.',
   '2. 로그인 후 매입임대는 goto https://apply.gh.or.kr/sb/sr/sr7280/selectPrchsAply.do , 그 밖의 임대는 goto https://apply.gh.or.kr/sb/sr/sr7270/selectSbscAplyHouse.do (임대주택 청약신청). 연습 모드일 때만 청약연습 https://apply.gh.or.kr/sb/sr/sr7230/selectSbscPrctHouse.do 을 쓴다.',
   '3. 계획의 noticeName과 같은 공고를 고르고 신청을 시작한다. 목록에 없으면(접수기간 아님) need_user.',
   '재공급(se=06)은 일반공급도 순위나 해당·기타지역을 고르지 않는다. 특별공급은 계획에 적힌 세부 유형과 주택형만 선택한다. 확인할 수 없는 자격은 추정하지 않고 need_user로 중단한다.',
   '4. 공급유형·순위를 계획대로 고르고 동의 항목에 체크한다. 임대는 supply 끝의 모집 대상(청년·신혼부부·일반 등)이 신청 계층이다. 신청서 작성 항목(주소·연락처·소득·자산·배점)은 신청자 답과 fill 키로 채운다(소득·자산은 해당 여부만). 금액을 직접 쓰라거나, 세대원(본인 외) 이름·주민번호, 거기에 없는 항목이면 need_user.',
   '5. 주택형을 계획의 unitType으로 고른다. 임대는 계획의 notes에 적힌 단지·주택형을 1지망으로 고르고 2지망 이하는 비워 둔다(필수면 need_user).',
   '6. 최종 확인에서 submit 액션. 전자서명은 다른 프로그램이 처리한다. 접수번호가 보이면 done.',
  ].join('\n')},
};
// The site for a notice comes from its source (domain/sources.ts); null when the person applies themselves.
export const siteFor=(noticeId:string):ApplicationSite|null=>applySiteOf(noticeId);

// Result of one VM step, reported to the server. Never contains a credential.
export const applicationStepSchema=z.object({
 state:z.enum(['progress','credentials','needs_user','ready','submitted','unknown','failed']),
 message:z.string().max(400).default(''),
 page:z.object({host:z.string().max(120),path:z.string().max(300),title:z.string().max(200)}).nullable().default(null),
 receipt:z.object({number:z.string().max(80),text:z.string().max(4000)}).nullable().default(null),
 summary:z.string().max(4000).default(''),
}).strict();
export type ApplicationStep=z.infer<typeof applicationStepSchema>;

// Providers publish continuous or daily intervals. Only 청약홈 uses fixed weekday hours.
const kstParts=(d:Date)=>{const k=new Date(d.getTime()+9*3600_000);return {day:k.toISOString().slice(0,10),minutes:k.getUTCHours()*60+k.getUTCMinutes(),weekday:k.getUTCDay()};};
const kstDate=(day:string,minutes:number)=>new Date(Date.parse(day+'T00:00:00+09:00')+minutes*60_000);
export function applicationStartAt(plan:ApplicationPlan,mode:ApplicationMode,now=new Date()):Date|null{
 if(mode==='dry'||(mode==='practice'&&plan.site!=='applyhome'))return now;
 if(plan.site!=='applyhome'){
  if(!plan.opensOn||!plan.closesOn||!plan.onlineSlots)return null;
  return nextProviderStart(providerSlots(plan.onlineSlots,plan.supply,plan.rank,plan.opensOn,plan.closesOn),now);
 }
 const open=9*60,close=17*60+30;
 const first=mode==='live'&&plan.opensOn?plan.opensOn:kstParts(now).day;
 const last=mode==='live'?plan.closesOn:null;
 for(let i=0;i<60;i++){
  const day=new Date(Date.parse(first+'T00:00:00+09:00')+i*86_400_000);const {day:d,weekday}=kstParts(day);
  if(last&&d>last)return null;
  if(weekday===0||weekday===6)continue;
  const start=kstDate(d,open+5),end=kstDate(d,close-20);
  if(now>=end)continue;
  return now>start?now:start;
 }
 return null;
}

// Practice navigation is server-selected. A missing practice type must not
// fall through to the live instructions for another programme.
export function practiceUrl(plan:ApplicationPlan):string|undefined {
 const type=plan.noticeName+' '+plan.supply;
 if(plan.site==='lh'&&/분양/.test(type)&&!/임대/.test(type))
  return 'https://apply.lh.or.kr/lhapply/apply/silh/silh01.do?mi=1385&uppAisTpCd=05&viewType=TEST';
 if(plan.site==='gh'&&/매입임대/.test(type))return 'https://apply.gh.or.kr/sb/sr/sr7240/selectPrchsAplyPrct.do';
 if(plan.site!=='sh')return siteGuides[plan.site].practiceStart;
 const routes:[RegExp,string,string,string][]=[
  [/미리내집|장기전세주택2/,'S48T6792C6813','13',''],
  [/장기전세/,'S48T1587C598','13','03'],
  [/행복주택/,'S48T1594C604','65','07'],
  [/청년안심/,'S48T2731C2771','79','10'],
  [/매입임대/,'S48T1589C602','45','04'],
  [/국민임대|공공임대/,'S48T1588C600','44','02'],
 ];
 const row=routes.find(([re])=>re.test(type.replace(/\s/g,'')));
 if(!row)return undefined;
 return 'https://www.i-sh.co.kr/app/lay2/program/'+row[1]+'/m_'+row[2]+'/appNoti/appExerciseUser_list.do'+(row[3]?'?splyTy='+row[3]:'');
}
