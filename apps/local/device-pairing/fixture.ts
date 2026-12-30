import {DatabaseSync} from "node:sqlite";
import {generateKeyPairSync,sign} from "node:crypto";
import {PairingProofStore,signingBytes,type Challenge,type PairScope} from "./proof.ts";
export const scope:PairScope={workspace:"synthetic-workspace",member:"human",confirmer:"existing-device",epoch:1,revision:1};
export function connect(path:string,now:()=>number){
  const db=new DatabaseSync(path,{timeout:3000,enableForeignKeyConstraints:true,enableDoubleQuotedStringLiterals:false});
  return {db,store:new PairingProofStore(db,now)};
}
export function candidate(){
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  return {key:publicKey.export({type:"spki",format:"der"}).toString("base64url"),proof:(challenge:Challenge)=>sign(null,signingBytes(challenge),privateKey).toString("base64url")};
}
