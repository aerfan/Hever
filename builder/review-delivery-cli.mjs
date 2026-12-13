import {isAbsolute} from "node:path";
import {runReviewDelivery} from "./review-delivery-queue.mjs";

const [root,repo,...args]=process.argv.slice(2);
if (!root || !isAbsolute(root) || !/^[a-z\d][a-z\d-]*\/[a-z\d][a-z\d._-]*$/i.test(repo??"") ||
    args.length!==1 || args[0]!=="--scheduled-check") {
  console.error("Usage: node review-delivery-cli.mjs <absolute trusted queue> <owner/repo> --scheduled-check");
  process.exitCode=2;
} else {
  const result=runReviewDelivery({root,expectedRepo:repo,operatorEnabled:true,mode:"normal"});
  console.log(JSON.stringify(result));
  if (result.status==="held") process.exitCode=1;
}
