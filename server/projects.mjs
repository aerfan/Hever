export const validRepo=s=>typeof s==="string"&&/^[a-z\d][a-z\d-]{0,38}\/[a-z\d_][\w.-]{0,99}$/i.test(s)&&!s.includes("..")&&!s.endsWith(".");
export function reviewFile(rows,id){
  if(!/^run-[\w.-]{1,130}-[1-9]\d{0,8}\.log$/.test(id)||id.includes(".."))return null;
  const matches=rows.filter(p=>p.status==="active"&&p.progress?.logFile===id&&p.target===p.repo+"#"+p.n+"@"+p.head&&
    validRepo(p.repo)&&/^[a-f0-9]{40}$/.test(p.head)&&id.endsWith("-"+p.n+".log"));
  return matches.length===1?id:null;
}
