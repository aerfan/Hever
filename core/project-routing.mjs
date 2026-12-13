// Adapters supply normalized, eligible routes and the repository reads.
export function discussion(item,pages,count){
  if(!Number.isSafeInteger(count)||count<0||!Array.isArray(pages)||!pages.every(Array.isArray))throw Error("Invalid discussion");
  const rows=pages.flat();
  const seen=new Set();
  for(const row of rows){
    if(!Number.isSafeInteger(row?.id)||row.id<1||seen.has(row.id)||typeof row.body!=="string")throw Error("Incomplete or duplicate comment");
    seen.add(row.id);
  }
  if(rows.length!==count)throw Error("Discussion changed during read");
  return {...item,commentCount:count,comments:rows.map(c=>({id:c.id,author:c.user?.login??null,at:c.created_at,updated:c.updated_at,body:c.body}))};
}
export function projectLane(repo,title,labels=[]){
  const text=[repo,title,...labels.map(l=>l.name??l)].join(" ");
  return /\b(infra(?:structure)?|payments?|billing|security|auth|login|migrations?|refunds?|settlement|payouts?|credentials?)\b/i.test(text)?"critical":"words";
}
export function stageOrder({primary,alternates=[],writer,pinned=false}){
  const valid=r=>r&&!r.hold&&typeof r.provider==="string"&&r.provider&&typeof r.model==="string"&&r.model.trim();
  if(pinned&&!valid(primary))return [];
  const seen=new Set();
  const ordered=(pinned?[primary]:[primary,...alternates]).filter(valid).filter(r=>{
    const id=(r.provider+"/"+r.model).toLowerCase();
    if(seen.has(id)||writer&&writer.provider===r.provider&&writer.model.toLowerCase()===r.model.toLowerCase())return false;
    seen.add(id);return true;
  });
  return writer?ordered.sort((a,b)=>Number(a.provider===writer.provider)-Number(b.provider===writer.provider)):ordered;
}
export async function attemptStage({routes,attempt,guard,limit=3}){
  const tried=new Set();
  while(tried.size<limit){
    const next=(await routes()).find(r=>!tried.has(r.provider+"/"+r.model));
    if(!next)return null;
    await guard();
    tried.add(next.provider+"/"+next.model);
    const data=await attempt(next);
    if(data)return {data,route:next};
  }
  return null;
}
