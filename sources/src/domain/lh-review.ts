// Shared by the web planner and the sealed browser. Keep this module dependency-free.
type Plan={noticeName:string;unitType:string|null;supply:string;rank:string};
const compact=(s:string)=>s.normalize('NFKC').replace(/\s/g,'').toUpperCase();
const block=/(?<![A-Z0-9])([A-Z]{0,3})\s*[-‐‑–]?\s*(\d+)(?:\s*[-‐‑–]\s*(\d+))?\s*(?:블록|블럭|BL(?:OCK)?)(?![A-Z0-9])/gi;
const key=(m:RegExpMatchArray)=>m[1].toUpperCase()+m[2]+(m[3]?'-'+m[3]:'');
const blocks=(s:string)=>new Set([...s.normalize('NFKC').matchAll(block)].map(key));
const typeCode=(s:string)=>compact(s).replace(/^0+(?=\d)/,'').replace(/(\.\d*?)0+(?=[A-Z]|$)/,'$1').replace(/\.(?=[A-Z]|$)/,'');
const unitOf=(raw:string)=>raw.match(/^(\d+(?:\.\d+)?[a-z]?)$/i)?.[1]??raw.match(/(\d+(?:\.\d+)?[a-z]?)\s*(?:형|㎡|m2)/i)?.[1];
export function lhTokens(plan:Plan){
 const title=plan.noticeName.normalize('NFKC').replace(/\[(?:정정|변경|수정|추가)[^\]]*\]/g,' ');
 const ids=blocks(title);
 const words=title.replace(block,' ').replace(/\([^)]*\)|\[[^\]]*\]/g,' ').trim().split(/\s+/).filter(w=>w.length>=2);
 const prefix=title.slice(0,title.search(block));
 const name=ids.size&&prefix.trim()?prefix.replace(/\([^)]*\)|\[[^\]]*\]/g,' ').trim().split(/\s+/).filter(Boolean):words.slice(0,2);
 const raw=plan.unitType?.trim()??'';
 const unit=unitOf(raw);
 return [...name,...Array.from(ids,id=>id+'BL'),...(unit?[unit]:[]),...(plan.rank==='해당없음'?[]:[plan.rank])];
}
export function lhMismatch(text:string,plan:Plan,rank=plan.rank):string|null{
 const expected=blocks(plan.noticeName),seen=blocks(text);
 if(expected.size&&(expected.size!==1||seen.size!==1||![...expected].every(id=>seen.has(id))))return '블록';
 const tokens=lhTokens({...plan,unitType:null,rank:'해당없음'}).filter(t=>![...expected].some(id=>id+'BL'===t));
 const flat=compact(text);
 if(!tokens.length||!tokens.every(t=>flat.includes(compact(t))))return '공고명';
 const raw=plan.unitType?.trim()??'';
 const unit=unitOf(raw);
 if(unit){
  const normalized=text.normalize('NFKC').toUpperCase();
  const codes=[...normalized.matchAll(/(?<![A-Z0-9.])\d+(?:\.\d+)?[A-Z]?(?![A-Z0-9.]|[-_]\w)/g)].map(m=>typeCode(m[0]));
  const want=typeCode(unit);
  const matches=(c:string)=>c===want||(!/[A-Z]/.test(want)&&/형/.test(raw)&&c.replace(/[A-Z]$/,'')===want);
  const labelled=[...normalized.matchAll(/(?:주택형|신청형별)\s*[:：]?\s*(\d+(?:\.\d+)?[A-Z]?)(?![A-Z0-9.])/g)];
  if(!codes.some(matches)||labelled.some(m=>!matches(typeCode(m[1]))))return '주택형';
 }else if(raw&&!flat.includes(compact(raw)))return '주택형';
 if(rank==='해당없음')rank=compact(plan.supply).match(/[1-3]순위/)?.[0]??rank;
 if(rank!=='해당없음'){
  const ranks=[...text.matchAll(/(?<!\d)([1-3])\s*순위/g)].map(m=>m[1]+'순위');
  if(!ranks.length||ranks.some(r=>r!==rank))return '청약 순위';
 }
 return null;
}
export function rankChoice(plan:Plan,label:string,prior:string,rule:unknown,fact:unknown,screen:string,answers:Record<string,unknown>){
 const choice=compact(label).match(/^([1-3]순위)/)?.[1];
 if(!choice)return null;
 const fixed=prior|| (plan.rank==='해당없음'?compact(plan.supply).match(/[1-3]순위/)?.[0]:plan.rank);
 if(fixed)return choice===fixed?choice:false;
 // Rental 신청순위 (수급·소득) has no saved answer to weigh: ask, never guess.
 if(!/일반공급/.test(compact(plan.supply))||choice==='3순위')return false;
 if(typeof rule!=='string'||compact(rule).length<6||!compact(screen).includes(compact(rule))||
    typeof fact!=='string'||!Object.hasOwn(answers,fact)||answers[fact]==null)return false;
 return choice;
}
