import {DatabaseSync} from "node:sqlite";
import {createSecretKey,randomBytes,type KeyObject} from "node:crypto";
import {DraftCache,type DraftScope,type DraftBroker,type DraftKey} from "./cache.ts";
export const scope:DraftScope={workspace:"synthetic-workspace",member:"member",device:"device",thread:"thread",epoch:1,authorityRevision:1};
export const scopeEquals=(a:DraftScope,b:DraftScope)=>a.workspace===b.workspace&&a.member===b.member&&a.device===b.device&&a.thread===b.thread&&a.epoch===b.epoch&&a.authorityRevision===b.authorityRevision;
export function connect(path:string,broker:DraftBroker){
  const db=new DatabaseSync(path,{timeout:3000,enableDoubleQuotedStringLiterals:false,enableForeignKeyConstraints:true});
  return {db,cache:new DraftCache(db,broker)};
}
export function authorityFixture(){
  const raw=randomBytes(32),original:DraftKey={id:"fixture-key-v1",material:createSecretKey(raw)};
  let currentScope=scope,active=true,key:DraftKey|null=original,calls=0,readOnly=false;
  const broker:DraftBroker={current:(s,op)=>active&&scopeEquals(s,currentScope)&&(!readOnly||op==="read"),key:()=>{calls++;return key;}};
  return {broker,raw,original,keyCalls:()=>calls,setScope:(s:DraftScope)=>currentScope=s,setActive:(x:boolean)=>active=x,
    setKey:(x:DraftKey|null)=>key=x,setReadOnly:(x:boolean)=>readOnly=x,
    replacement:(id=original.id):DraftKey=>({id,material:createSecretKey(randomBytes(32))}),
  };
}
