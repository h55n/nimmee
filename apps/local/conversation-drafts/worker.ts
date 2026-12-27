import {readFileSync} from "node:fs";
import {createSecretKey} from "node:crypto";
import {connect,scope,scopeEquals} from "./fixture.ts";
const [path,operation]=process.argv.slice(2);
if(!path||!["save","lost"].includes(operation))throw Error("invalid fixture operation");
const input=JSON.parse(readFileSync(0,"utf8")) as {key:string;expected:number|null;text:string;receipt:string};
const raw=Buffer.from(input.key,"base64url"),material=createSecretKey(raw);raw.fill(0);
const {db,cache}=connect(path,{current:s=>scopeEquals(s,scope),key:()=>({id:"fixture-key-v1",material})});
try{
  const r=cache.save(scope,input.expected,input.text,input.receipt);
  if(operation==="lost")process.exit(37);
  process.stdout.write(JSON.stringify({ok:true,receipt:r})+"\n");
}catch(e){process.stdout.write(JSON.stringify({ok:false,error:(e as Error).message})+"\n");}
finally{db.close();}
