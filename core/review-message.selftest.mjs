import assert from "node:assert/strict";
import {nextChecker,reviewMessage} from "./review-message.mjs";
const phase="held: Independent review found missing evidence";
const facts={phase, notes:4,concerns:true,checks:["tests","design"],retry:"3:00 PM"};
const held=reviewMessage(facts);
assert.equal(held.label,"Checks needed");
assert.match(held.why,/4 notes/);
assert.doesNotMatch(held.why,/3:00|Claude/);
assert.match(held.detail.join(" "),/tests, design/);
assert.match(reviewMessage({retry:"3:00 PM"}).why,/3:00 PM/);
assert.match(reviewMessage({...facts,paused:true}).label,/Paused/);
assert.match(reviewMessage({...facts,next:"alternate"}).why,/alternate/);
assert.match(reviewMessage({...facts,phase:"posted"}).why,/confirmed/);
const attempt={priority:true,phase,author:"one a",previous:"one b",candidates:["one a","one b","one c"],hasNewContext:true};
assert.equal(nextChecker(attempt),"one c");
for(const diff of [{priority:false},{phase:"posted"},{tried:true},{hasNewContext:false},{previous:"unknown"},{candidates:["one a","one b","two a"]}])
 assert.equal(nextChecker({...attempt,...diff}),null);
console.log("review status tests passed");
