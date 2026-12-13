// An unknown author or an unverified model cannot establish reviewer independence.
export function candidates(entries,by){
 if(!/^[\w.-]+ [\w.-]+$/.test(by)||by==="configured reviewer")return [];
 const [tool,id]=by.split(" ");
 if(!entries.some(x=>x.tool===tool&&x.model===id))return [];
 return entries.filter(x=>typeof x?.model==="string"&&typeof x.tool==="string"&&x.model.toLowerCase()!==id.toLowerCase()&&/^[\w.-]+$/.test(x.model)&&/^[\w.-]+$/.test(x.tool)).sort((a,b)=>Number(a.tool===tool)-Number(b.tool===tool));
}
export function parse(txt){
 const fence=String.fromCharCode(96).repeat(3);
 const json=txt.split(new RegExp("^"+fence+"json\\s*$","mi"));
 return JSON.parse(json.length===1?txt:json.at(-1).split(new RegExp("^"+fence+"\\s*$","m"))[0]);
}
export function agreement(a,b,c){
 return ["APPROVE","COMMENT","REQUEST_CHANGES"].includes(a?.event)&&a.event===b?.event&&a.event===c?.event&&b.complete===true&&c.complete===true&&c.agree===true&&[b,c].every(x=>Array.isArray(x.missing)&&x.missing.length===0&&Array.isArray(x.comments))&&Array.isArray(a.comments)&&
 (a.event!=="APPROVE"||[a,b,c].every(x=>!x.comments.length))&&
 (a.event!=="REQUEST_CHANGES"||(c.comments.length>0 && c.comments.every(x=>x && typeof x.path==="string" && Number.isSafeInteger(x.line) && [a,b].every(y=>y.comments.some(z=>z?.path===x.path&&z.line===x.line)))));
}
