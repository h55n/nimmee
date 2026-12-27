import {readFileSync} from "node:fs";
import {connect,scope} from "./fixture.ts";
const [path,mode]=process.argv.slice(2);
if(!path||!["consume","lost-result"].includes(mode)) throw Error("invalid_test_mode");
const request=JSON.parse(readFileSync(0,"utf8"));
const {db,store}=connect(path,()=>100);
try {
  const receipt=store.consume(scope,request.id,request.token,request.signature);
  if(mode==="lost-result")process.exit(37);
  process.stdout.write(JSON.stringify({ok:true,receipt:receipt.receiptDigest})+"\n");
}catch(e){process.stdout.write(JSON.stringify({ok:false,reason:(e as Error).message})+"\n")}
finally{db.close();}
