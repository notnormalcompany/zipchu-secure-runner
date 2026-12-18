// Nothing here reads a resident number. Require explicit checked states
// even when the site preselects the first option in every group.
export async function chooseCourtOptions(page){
 const selected=[];
 for(const [phase,pattern] of [
  ['target',/^본인$/],['document',/^가족관계증명서$/],['variant',/^일반(증명서)?$/],
  ['disclosure',/^전부\s*비공개$/],['delivery',/^직접\s*인쇄$/],
  ['purpose',/^개인\s*신분\s*또는\s*가족관계\s*증명$/],
 ]){
  const radio=page.getByRole('radio',{name:pattern,includeHidden:true});
  if(await radio.count()!==1)return {phase};
  if(!await radio.isChecked()){
   const label=page.locator('label:visible').filter({hasText:pattern});
   if(await label.count()!==1)return {phase};
   await label.click({timeout:2500});
  }
  if(!await radio.isChecked())return {phase};
  selected.push(radio);
 }
 const button=page.locator('button:visible,a:visible').filter({hasText:/^\s*신청하기\s*$/});
 if(await button.count()!==1||!await button.isEnabled())return {phase:'button'};
 for(const r of selected)if(!await r.isChecked())return {phase:'changed'};
 if(await page.getByRole('radio',{name:/^(전부\s*공개|신청대상자\s*본인만\s*공개|가족|전자문서지갑|화면\s*열람)$/,checked:true,includeHidden:true}).count())return {phase:'conflict'};
 return {phase:'ready',button};
}

export async function readCourtRows(frame,identity){
 return frame.evaluate(expected=>{
  const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
  if(![...document.querySelectorAll('h1,h2,h3,caption,strong,div,span,p')].some(e=>visible(e)&&/^가족관계증명서\(일반\)$/.test(e.innerText.replace(/\s/g,''))))return null;
  const rows=[];
  for(const table of document.querySelectorAll('table')){
   const trs=[...table.rows].filter(visible);
   const header=trs.find(r=>[...r.cells].some(c=>c.innerText.replace(/\s/g,'')==='출생연월일'));
   if(!header)continue;
   const keys=[...header.cells].map(e=>e.innerText.replace(/\s/g,''));
   const idx=['구분','성명','출생연월일'].map(k=>keys.indexOf(k));
   if(idx.includes(-1))return null;
   for(const tr of trs.slice(trs.indexOf(header)+1)){
    const [relation,name,date]=idx.map(i=>tr.cells[i]?.innerText.replace(/\s/g,'')||'');
    if(!/^(본인|부|모|배우자|자녀)$/.test(relation))continue;
    const match=date.match(/^(\d{4})[년./-](\d{1,2})[월./-](\d{1,2})일?$/);
    if(!match||!/^[가-힣]{2,20}$/.test(name))return null;
    rows.push({relation,name,birth:match[1]+'-'+match[2].padStart(2,'0')+'-'+match[3].padStart(2,'0')});
   }
  }
  const self=rows.filter(r=>r.relation==='본인');
  return self.length===1&&self[0].name===expected.name&&self[0].birth.replaceAll('-','')===expected.birth?rows:null;
 },identity);
}
