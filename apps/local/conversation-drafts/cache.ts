import {DatabaseSync} from "node:sqlite";
import {KeyObject,createHash,createHmac,hkdfSync,createSecretKey,createCipheriv,createDecipheriv,randomBytes,timingSafeEqual} from "node:crypto";

export type DraftScope=Readonly<{workspace:string;member:string;device:string;thread:string;epoch:number;authorityRevision:number}>;
export type DraftValue=Readonly<{revision:number;text:string|null}>;
export type DraftReceipt=Readonly<{revision:number;cleared:boolean}>;
export type DraftKey=Readonly<{id:string;material:KeyObject}>;
export interface DraftBroker{
  current(scope:DraftScope,operation:"read"|"write"):boolean;
  key(scope:DraftScope):DraftKey|null;
}
type Failure="invalid"|"unavailable"|"conflict"|"capacity"|"incompatible_database"|"private_database_required";
export class DraftError extends Error{
  readonly code:Failure;
  constructor(code:Failure){super("Draft cache "+code);this.name="DraftError";this.code=code;}
}
function need(ok:unknown,code:Failure="unavailable"):asserts ok{if(!ok)throw new DraftError(code);}
const id=(v:unknown):v is string=>typeof v==="string"&&v.length<=512&&Array.from(v).length>0&&Array.from(v).length<=256&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v);
const rev=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0&&v<Number.MAX_SAFE_INTEGER;
const hex=(v:unknown):v is string=>typeof v==="string"&&v.length===64&&!/[^0-9a-f]/.test(v);
const equal=(a:string,b:string)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));
const canonical=(v:readonly unknown[])=>Buffer.from(JSON.stringify(v),"utf8");
const hash=(v:Buffer)=>createHash("sha256").update(v).digest("hex");
function scopeOf(s:DraftScope):DraftScope{
  need(s&&typeof s==="object","invalid");
  const descriptors=Object.getOwnPropertyDescriptors(s),names=["workspace","member","device","thread","epoch","authorityRevision"];
  need(Reflect.ownKeys(descriptors).length===names.length&&names.every(k=>Object.hasOwn(descriptors,k)&&Object.hasOwn(descriptors[k],"value")),"invalid");
  need(id(s.workspace)&&id(s.member)&&id(s.device)&&id(s.thread)&&rev(s.epoch)&&rev(s.authorityRevision),"invalid");
  return Object.freeze({workspace:s.workspace,member:s.member,device:s.device,thread:s.thread,epoch:s.epoch,authorityRevision:s.authorityRevision});
}
const parts=(s:DraftScope)=>[s.workspace,s.member,s.device,s.thread,s.epoch,s.authorityRevision] as const;
const scopeHash=(s:DraftScope)=>hash(canonical(["nimmee-draft-scope-v1",...parts(s)]));
function validText(v:unknown):v is string{
  return typeof v==="string"&&v.length<=65_536&&Buffer.byteLength(v,"utf8")<=65_536&&!/[\u0000\uD800-\uDFFF]/u.test(v);
}
type Keys={id:string;cipher:KeyObject;mac:KeyObject;proof:string};
function mac(key:KeyObject,v:readonly unknown[]):string{return createHmac("sha256",key).update(canonical(v)).digest("hex");}
function derive(s:DraftScope,key:DraftKey):Keys{
  need(key&&id(key.id)&&key.material instanceof KeyObject&&key.material.type==="secret"&&key.material.symmetricKeySize===32);
  const salt=Buffer.from(scopeHash(s),"hex");
  const make=(label:string)=>{
    const bytes=Buffer.from(hkdfSync("sha256",key.material,salt,canonical([label,key.id]),32));
    try{return createSecretKey(bytes);}finally{bytes.fill(0);}
  };
  const cipher=make("nimmee-draft-encryption-v1"),auth=make("nimmee-draft-receipt-v1");
  return {id:key.id,cipher,mac:auth,proof:mac(auth,["nimmee-draft-key-check-v1",scopeHash(s),key.id])};
}
const aad=(s:DraftScope,keyId:string,revision:number)=>canonical(["nimmee-draft-record-v1",...parts(s),keyId,revision]);
type Encrypted={nonce:Uint8Array;cipher:Uint8Array;tag:Uint8Array};
type Row=Encrypted&{revision:number;key_id:string};
type ReceiptRow={key_id:string;receipt_hash:string;command_hash:string;result_hash:string;revision:number;cleared:number;nonce:Uint8Array};
function seal(s:DraftScope,k:Keys,revision:number,text:string|null):Encrypted{
  const raw=text===null?Buffer.from([0]):Buffer.concat([Buffer.from([1]),Buffer.from(text,"utf8")]);
  try{
    const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",k.cipher,nonce,{authTagLength:16});
    cipher.setAAD(aad(s,k.id,revision));
    return {nonce,cipher:Buffer.concat([cipher.update(raw),cipher.final()]),tag:cipher.getAuthTag()};
  }finally{raw.fill(0);}
}
function openText(s:DraftScope,k:Keys,row:Row):string|null{
  need(rev(row.revision)&&row.key_id===k.id&&row.nonce instanceof Uint8Array&&row.nonce.length===12&&
    row.cipher instanceof Uint8Array&&row.cipher.length>=1&&row.cipher.length<=65_537&&row.tag instanceof Uint8Array&&row.tag.length===16);
  let raw:Buffer|undefined,part:Buffer|undefined,last:Buffer|undefined;
  try{
    const cipher=createDecipheriv("aes-256-gcm",k.cipher,row.nonce,{authTagLength:16});
    cipher.setAAD(aad(s,k.id,row.revision));cipher.setAuthTag(row.tag);
    part=cipher.update(row.cipher);last=cipher.final();raw=Buffer.concat([part,last]);
    if(raw.length===1&&raw[0]===0)return null;
    need(raw[0]===1);
    const decoded=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(raw.subarray(1));
    need(validText(decoded)&&Buffer.from(decoded,"utf8").equals(raw.subarray(1)));return decoded;
  }catch{throw new DraftError("unavailable");}
  finally{raw?.fill(0);part?.fill(0);last?.fill(0);}
}
const appId=0x4e445246;
const statements=[
  "CREATE TABLE draft(scope_hash TEXT PRIMARY KEY,key_id TEXT NOT NULL,revision INTEGER NOT NULL,nonce BLOB NOT NULL,cipher BLOB NOT NULL,tag BLOB NOT NULL) STRICT",
  "CREATE TABLE receipt(scope_hash TEXT NOT NULL,key_id TEXT NOT NULL,receipt_hash TEXT NOT NULL,command_hash TEXT NOT NULL,result_hash TEXT NOT NULL,revision INTEGER NOT NULL,cleared INTEGER NOT NULL CHECK(cleared IN(0,1)),nonce BLOB NOT NULL,\n PRIMARY KEY(scope_hash,receipt_hash), UNIQUE(scope_hash,key_id,nonce), UNIQUE(scope_hash,revision), FOREIGN KEY(scope_hash) REFERENCES draft(scope_hash)) STRICT",
];
const schema=statements.join(";\n")+";",expectedSchema=[...statements].sort();
export class DraftCache{
  readonly #db:DatabaseSync;
  readonly #broker:DraftBroker;
  #failed=false;
  constructor(db:DatabaseSync,broker:DraftBroker){
    this.#db=db;this.#broker=broker;
    need(db.prepare("PRAGMA database_list").all().every(x=>x.name==="main"),"private_database_required");
    this.#transaction(()=>{
      const app=db.prepare("PRAGMA main.application_id").get()?.application_id,version=db.prepare("PRAGMA main.user_version").get()?.user_version;
      const rows=db.prepare("SELECT sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
      if(app===appId&&version===1){const actual=rows.map(x=>x.sql).sort();
        need(actual.length===expectedSchema.length&&actual.every((x,i)=>x===expectedSchema[i]),"incompatible_database");return;}
      need(app===0&&version===0&&rows.length===0,"incompatible_database");
      db.exec(schema);db.exec("PRAGMA main.application_id="+appId+"; PRAGMA main.user_version=1");
    });
    db.exec("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA main.journal_mode=WAL; PRAGMA main.synchronous=FULL");
  }
  #transaction<T>(fn:()=>T):T{
    need(!this.#failed);let started=false;
    try{this.#db.exec("BEGIN IMMEDIATE");started=true;const r=fn();this.#db.exec("COMMIT");started=false;return r;}
    catch(e){if(started)try{this.#db.exec("ROLLBACK");}catch{this.#failed=true;}
      if(e instanceof DraftError)throw e;throw new DraftError("unavailable");}
  }
  #current(s:DraftScope,operation:"read"|"write"){
    try{need(this.#broker.current(s,operation)===true);}catch{throw new DraftError("unavailable");}
  }
  #keys(s:DraftScope,operation:"read"|"write"):Keys{
    try{this.#current(s,operation);const m=this.#broker.key(s);need(m);const k=derive(s,m);this.#current(s,operation);return k;}
    catch{throw new DraftError("unavailable");}
  }
  #finish(s:DraftScope,operation:"read"|"write",k:Keys){
    const current=this.#keys(s,operation);need(current.id===k.id&&equal(current.proof,k.proof));
  }
  #row(scope:string):Row|null{
    const r=this.#db.prepare("SELECT revision,key_id,nonce,cipher,tag FROM main.draft WHERE scope_hash=?").get(scope);
    return r?r as Row:null;
  }
  #resultHash(h:string,k:Keys,receipt:string,command:string,revision:number,cleared:boolean,nonce:Uint8Array){
    return mac(k.mac,["nimmee-draft-result-v1",h,k.id,receipt,command,revision,cleared,Buffer.from(nonce).toString("base64url")]);
  }
  #verifiedReceipt(h:string,k:Keys,r:ReceiptRow):DraftReceipt{
    need(r.key_id===k.id&&hex(r.receipt_hash)&&hex(r.command_hash)&&hex(r.result_hash)&&rev(r.revision)&&
      (r.cleared===0||r.cleared===1)&&r.nonce instanceof Uint8Array&&r.nonce.length===12);
    const result={revision:r.revision,cleared:r.cleared===1};
    need(equal(r.result_hash,this.#resultHash(h,k,r.receipt_hash,r.command_hash,result.revision,result.cleared,r.nonce)));
    return result;
  }
  #verifiedCurrent(s:DraftScope,h:string,k:Keys,row:Row|null):DraftValue|null{
    const latest=this.#db.prepare("SELECT key_id,receipt_hash,command_hash,result_hash,revision,cleared,nonce FROM main.receipt WHERE scope_hash=? ORDER BY revision DESC LIMIT 1").get(h) as ReceiptRow|undefined;
    if(!row){need(!latest);return null;}
    need(latest);
    const result=this.#verifiedReceipt(h,k,latest),text=openText(s,k,row);
    need(result.revision===row.revision&&result.cleared===(text===null)&&Buffer.from(latest.nonce).equals(row.nonce));
    return {revision:row.revision,text};
  }
  read(scope:DraftScope):DraftValue|null{
    const s=scopeOf(scope),h=scopeHash(s);
    return this.#transaction(()=>{
      const k=this.#keys(s,"read"),row=this.#row(h),result=this.#verifiedCurrent(s,h,k,row);
      this.#finish(s,"read",k);return result;
    });
  }
  save(scope:DraftScope,expected:number|null,text:string,receiptKey:string):DraftReceipt{
    need(validText(text),"invalid");return this.#mutate(scope,expected,text,receiptKey);
  }
  clear(scope:DraftScope,expected:number|null,receiptKey:string):DraftReceipt{
    return this.#mutate(scope,expected,null,receiptKey);
  }
  #count(sql:string,params:readonly string[],limit:number){
    const n=this.#db.prepare(sql).get(...params)?.n;need(typeof n==="number"&&n<limit,"capacity");
  }
  #mutate(scope:DraftScope,expected:number|null,text:string|null,receiptKey:string):DraftReceipt{
    const s=scopeOf(scope),h=scopeHash(s);
    need((expected===null||rev(expected))&&id(receiptKey),"invalid");
    return this.#transaction(()=>{
      const k=this.#keys(s,"write"),row=this.#row(h);
      // Verify current ciphertext before replacing or disclosing a prior receipt.
      this.#verifiedCurrent(s,h,k,row);
      const receipt=mac(k.mac,["nimmee-draft-receipt-id-v1",h,receiptKey]),
        command=mac(k.mac,["nimmee-draft-command-v1",h,k.id,receipt,expected,text===null?"clear":"save",text]);
      const previous=this.#db.prepare("SELECT key_id,receipt_hash,command_hash,result_hash,revision,cleared,nonce FROM main.receipt WHERE scope_hash=? AND receipt_hash=?").get(h,receipt) as ReceiptRow|undefined;
      if(previous){
        const result=this.#verifiedReceipt(h,k,previous);
        need(equal(previous.command_hash,command),"conflict");
        this.#finish(s,"write",k);return result;
      }
      need((row?.revision??null)===expected,"conflict");
      const revision=(row?.revision??0)+1;need(rev(revision),"capacity");
      if(!row)this.#count("SELECT count(*) AS n FROM main.draft",[],1024);
      this.#count("SELECT count(*) AS n FROM main.receipt WHERE scope_hash=?",[h],256);
      this.#count("SELECT count(*) AS n FROM main.receipt",[],8192);
      const enc=seal(s,k,revision,text),total=this.#db.prepare("SELECT coalesce(sum(length(cipher)),0) AS n FROM main.draft").get()?.n;
      need(typeof total==="number"&&total-(row?.cipher.length??0)+enc.cipher.length<=32*1024*1024,"capacity");
      this.#db.prepare("INSERT INTO main.draft VALUES(?,?,?,?,?,?) ON CONFLICT(scope_hash) DO UPDATE SET key_id=excluded.key_id,revision=excluded.revision,nonce=excluded.nonce,cipher=excluded.cipher,tag=excluded.tag")
        .run(h,k.id,revision,enc.nonce,enc.cipher,enc.tag);
      const resultHash=this.#resultHash(h,k,receipt,command,revision,text===null,enc.nonce);
      this.#db.prepare("INSERT INTO main.receipt VALUES(?,?,?,?,?,?,?,?)").run(h,k.id,receipt,command,resultHash,revision,text===null?1:0,enc.nonce);
      this.#finish(s,"write",k);return {revision,cleared:text===null};
    });
  }
}
