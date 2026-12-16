import {z} from 'zod';

// One continuous online interval in Korea. Disjoint days are separate rows.
// Keep the extraction schema simple for Gemini. Validate again at the boundary.
export const providerSlotSchema=z.object({
  group:z.string().describe('전 대상 공통이면 전체, 아니면 우선공급·일반공급·순위·모집대상 등 적용 대상 원문'),
  start:z.string().describe('한국시간 YYYY-MM-DDTHH:mm'),
  end:z.string().describe('한국시간 YYYY-MM-DDTHH:mm'),
  evidence:z.string().describe('인터넷 접수 일시와 연속 접수 여부를 밝힌 공고문 원문'),
});
export type ProviderSlot=z.infer<typeof providerSlotSchema>;
export const slotTime=(value:string)=>Date.parse(value+':00+09:00');
export function validSlot(slot:ProviderSlot){
  const valid=(s:string)=>/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(s)&&
    Number.isFinite(slotTime(s))&&new Date(slotTime(s)+9*3600000).toISOString().slice(0,16)===s;
  if(!valid(slot.start)||!valid(slot.end)||slot.start>=slot.end||!slot.group.trim()||!slot.evidence.trim())return false;
  const t=slot.evidence.replace(/\s/g,'');
  if(/(?:인터넷|온라인|PC)(?:청약|신청|접수)*(?:은|는)?(?:불가|불가능|미운영)|(?:방문|현장|우편|이메일)접수만/.test(t))return false;
  const documented=(s:string)=>{
    const [h,m]=s.slice(11).split(':').map(Number);
    return new RegExp('(?:^|[^0-9])0?'+h+'(?::'+String(m).padStart(2,'0')+'(?![0-9])|시'+(m?m+'분':'(?![0-9])')+')').test(slot.evidence);
  };
  if(!documented(slot.start)||!documented(slot.end))return false;
  // LH phrases a continuous period as '24시간 (단, 개시일과 마감일 제외)'.
  // Those two boundaries are already represented by the explicit clock times.
  const limits=t.replace(/(?:개시|시작|첫)일(?:과|및|·|,|~)(?:접수)?(?:마감|종료)일제외/g,'');
  if(slot.start.slice(0,10)!==slot.end.slice(0,10)&&(!/24시간|상시접수|연속접수/.test(t)||/제외|불가|중단|점검|매일/.test(limits)))return false;
  return true;
}

export function providerSlots(slots:ProviderSlot[],supply:string,rank:string,first:string,last:string){
  const choice=supply.replace(/\s/g,'');
  return slots.filter(s=>{
    const group=s.group.replace(/\s/g,'');
    return (group==='전체'||(group.length>=2&&(choice===group||rank===group||supply.split(/\s+/).includes(group)||choice===group+rank)))&&validSlot(s)&&
      s.start.slice(0,10)>=first&&s.end.slice(0,10)<=last;
  }).sort((a,b)=>a.start.localeCompare(b.start));
}

export function nextProviderStart(slots:ProviderSlot[],now:Date){
  for(const slot of slots){
    const start=Math.max(now.getTime(),slotTime(slot.start));
    if(start<slotTime(slot.end)-20*60_000)return new Date(start);
  }
  return null;
}
