import {DatabaseSync} from "node:sqlite";
import {createHash,timingSafeEqual} from "node:crypto";

export type SkillScope=Readonly<{workspace:string;member:string;authorityRevision:number}>;
export type SkillDocument=Readonly<{title:string;markdown:string;declaredTools:readonly string[]}>;
export type Head=Readonly<{revision:number;digest:string}>;
export type Pin=Readonly<{revision:number;digest:string;enabled:boolean}>;
type VersionIntent=Readonly<{kind:"version";skill:string;expected:Head|null;document:SkillDocument}>;
type PinIntent=Readonly<{kind:"pin";skill:string;agent:string;expected:Pin|null;digest:string;enabled:boolean}>;
export type SkillIntent=VersionIntent|PinIntent;
export type Target=Readonly<{kind:"readHead"|"readVersion"|"readPin"|"editVersion"|"editPin";skill:string;agent?:string;digest?:string}>;
export interface SkillReviewBroker {
  current(scope:SkillScope,target:Target):boolean;
  approved(scope:SkillScope,reviewId:string,digest:string):boolean;
}
export type SkillReceipt=Readonly<{kind:"version"|"pin";skill:string;agent?:string;revision:number;digest:string;enabled?:boolean}>;
export type SkillReview=Readonly<{intent:SkillIntent;digest:string;current:Head|Pin|null;contentDigest:string}>;
type Failure="invalid"|"unavailable"|"conflict"|"capacity"|"incompatible_database"|"private_database_required";
export class SkillError extends Error{
  readonly code:Failure;
  constructor(code:Failure){super("Skill registry "+code);this.name="SkillError";this.code=code;}
}
function requireValue(ok:unknown,code:Failure="unavailable"):asserts ok{if(!ok)throw new SkillError(code);}
const scalar=(v:unknown):v is string=>typeof v==="string"&&v.length<=512&&Array.from(v).length>0&&Array.from(v).length<=256&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v);
const hash=(v:unknown):v is string=>typeof v==="string"&&v.length===64&&!/[^0-9a-f]/.test(v);
const rev=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0&&v<Number.MAX_SAFE_INTEGER;
const sha=(value:readonly unknown[])=>createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");
const sameHash=(a:string,b:string)=>hash(a)&&hash(b)&&timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));
function fields(v:unknown,names:readonly string[]):boolean{
  if(!v||typeof v!=="object"||(Object.getPrototypeOf(v)!==Object.prototype&&Object.getPrototypeOf(v)!==null))return false;
  const descriptors=Object.getOwnPropertyDescriptors(v),keys=Reflect.ownKeys(descriptors);
  return keys.length===names.length&&names.every(k=>Object.hasOwn(descriptors,k)&&Object.hasOwn(descriptors[k],"value"));
}
function scopeOf(s:SkillScope):SkillScope{
  requireValue(fields(s,["workspace","member","authorityRevision"])&&scalar(s.workspace)&&scalar(s.member)&&rev(s.authorityRevision),"invalid");
  return Object.freeze({workspace:s.workspace,member:s.member,authorityRevision:s.authorityRevision});
}
function boundedText(v:unknown,bytes:number,newlines:boolean):v is string {
  if(typeof v!=="string"||v.length===0||v.length>bytes||Buffer.byteLength(v,"utf8")>bytes)return false;
  return !(newlines?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u:/[\u0000-\u001f\u007f\uD800-\uDFFF]/u).test(v);
}
function documentOf(d:SkillDocument):SkillDocument {
  requireValue(fields(d,["title","markdown","declaredTools"])&&boundedText(d.title,512,false)&&boundedText(d.markdown,65_536,true)&&Array.isArray(d.declaredTools)&&d.declaredTools.length<=32,"invalid");
  const tools=[...d.declaredTools];
  requireValue(tools.every(x=>typeof x==="string"&&x.length>=1&&x.length<=96&&!/[^a-zA-Z0-9_.:-]/.test(x))&&new Set(tools).size===tools.length,"invalid");
  // Tool names are inert declarations. Canonical order removes set-order ambiguity in review.
  tools.sort();
  return Object.freeze({title:d.title,markdown:d.markdown,declaredTools:Object.freeze(tools)});
}
const contentHash=(d:SkillDocument)=>sha(["nimmee-skill-content-v1",d.title,d.markdown,d.declaredTools]);
function headOf(h:Head|null):Head|null{
  if(h===null)return null;
  requireValue(fields(h,["revision","digest"])&&rev(h.revision)&&hash(h.digest),"invalid");
  return Object.freeze({revision:h.revision,digest:h.digest});
}
function pinOf(p:Pin|null):Pin|null{
  if(p===null)return null;
  requireValue(fields(p,["revision","digest","enabled"])&&rev(p.revision)&&hash(p.digest)&&typeof p.enabled==="boolean","invalid");
  return Object.freeze({revision:p.revision,digest:p.digest,enabled:p.enabled});
}
function intentOf(i:SkillIntent):SkillIntent{
  requireValue(fields(i,["kind","skill","expected","document"])||fields(i,["kind","skill","agent","expected","digest","enabled"]),"invalid");
  requireValue(scalar(i.skill),"invalid");
  if(i.kind==="version"){
    requireValue(fields(i,["kind","skill","expected","document"]),"invalid");
    return Object.freeze({kind:i.kind,skill:i.skill,expected:headOf(i.expected),document:documentOf(i.document)});
  }
  requireValue(fields(i,["kind","skill","agent","expected","digest","enabled"])&&i.kind==="pin"&&scalar(i.agent)&&hash(i.digest)&&typeof i.enabled==="boolean","invalid");
  return Object.freeze({kind:i.kind,skill:i.skill,agent:i.agent,expected:pinOf(i.expected),digest:i.digest,enabled:i.enabled});
}
function target(i:SkillIntent):Target{
  return Object.freeze(i.kind==="version"?{kind:"editVersion",skill:i.skill,digest:contentHash(i.document)}:{kind:"editPin",skill:i.skill,agent:i.agent,digest:i.digest});
}
const sameHead=(a:Head|null,b:Head|null)=>a===null||b===null?a===b:a.revision===b.revision&&sameHash(a.digest,b.digest);
const samePin=(a:Pin|null,b:Pin|null)=>sameHead(a,b)&&(a?.enabled===b?.enabled);
function reviewHash(s:SkillScope,i:SkillIntent):string{
  const expected=i.expected===null?null:i.kind==="version"?[i.expected.revision,i.expected.digest]:[i.expected.revision,i.expected.digest,i.expected.enabled];
  return sha(["nimmee-skill-review-v1",s.workspace,s.member,s.authorityRevision,i.kind,i.skill,expected,
    ...(i.kind==="version"?[contentHash(i.document)]:[i.agent,i.digest,i.enabled])]);
}
const appId=0x4e534b4c;
const statements=[
  "CREATE TABLE version(workspace TEXT NOT NULL,skill TEXT NOT NULL,digest TEXT NOT NULL,title TEXT NOT NULL,markdown TEXT NOT NULL,tools TEXT NOT NULL,bytes INTEGER NOT NULL CHECK(bytes>0),\n PRIMARY KEY(workspace,skill,digest)) STRICT",
  "CREATE TABLE head(workspace TEXT NOT NULL,skill TEXT NOT NULL,revision INTEGER NOT NULL,digest TEXT NOT NULL,\n PRIMARY KEY(workspace,skill), FOREIGN KEY(workspace,skill,digest) REFERENCES version(workspace,skill,digest)) STRICT",
  "CREATE TABLE pin(workspace TEXT NOT NULL,agent TEXT NOT NULL,skill TEXT NOT NULL,revision INTEGER NOT NULL,digest TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),\n PRIMARY KEY(workspace,agent,skill), FOREIGN KEY(workspace,skill,digest) REFERENCES version(workspace,skill,digest)) STRICT",
  "CREATE TABLE receipt(workspace TEXT NOT NULL,member TEXT NOT NULL,receipt_key TEXT NOT NULL,review_id TEXT NOT NULL,intent_hash TEXT NOT NULL,result TEXT NOT NULL,\n PRIMARY KEY(workspace,member,receipt_key), UNIQUE(workspace,member,review_id)) STRICT",
  "CREATE TRIGGER version_no_update BEFORE UPDATE ON version BEGIN SELECT RAISE(ABORT,'immutable version'); END",
  "CREATE TRIGGER version_no_delete BEFORE DELETE ON version BEGIN SELECT RAISE(ABORT,'immutable version'); END",
];
const schema=statements.join(";\n")+";";
const expectedSchema=[...statements].sort();
export class SkillRegistry {
  readonly #db:DatabaseSync;
  readonly #broker:SkillReviewBroker;
  #failed=false;
  constructor(db:DatabaseSync,broker:SkillReviewBroker){
    this.#db=db;this.#broker=broker;
    requireValue(db.prepare("PRAGMA database_list").all().every(x=>x.name==="main"),"private_database_required");
    this.#transaction(()=>{
      const app=db.prepare("PRAGMA main.application_id").get()?.application_id,ver=db.prepare("PRAGMA main.user_version").get()?.user_version;
      const rows=db.prepare("SELECT sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
      if(app===appId&&ver===1){
        const actual=rows.map(x=>x.sql).sort();
        requireValue(actual.length===expectedSchema.length&&actual.every((x,j)=>x===expectedSchema[j]),"incompatible_database");return;
      }
      requireValue(app===0&&ver===0&&rows.length===0,"incompatible_database");
      db.exec(schema);db.exec("PRAGMA main.application_id="+appId+"; PRAGMA main.user_version=1");
    });
    db.exec("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA main.journal_mode=WAL; PRAGMA main.synchronous=FULL");
  }
  #transaction<T>(fn:()=>T):T{
    requireValue(!this.#failed);let started=false;
    try{this.#db.exec("BEGIN IMMEDIATE");started=true;const r=fn();this.#db.exec("COMMIT");started=false;return r;}
    catch(e){if(started)try{this.#db.exec("ROLLBACK");}catch{this.#failed=true;}if(e instanceof SkillError)throw e;throw new SkillError("unavailable");}
  }
  #allowed(s:SkillScope,t:Target){try{requireValue(this.#broker.current(s,Object.freeze({...t}))===true);}catch{throw new SkillError("unavailable");}}
  #reviewed(s:SkillScope,id:string,digest:string){try{requireValue(this.#broker.approved(s,id,digest)===true);}catch{throw new SkillError("unavailable");}}
  #head(w:string,skill:string):Head|null{
    const r=this.#db.prepare("SELECT revision,digest FROM main.head WHERE workspace=? AND skill=?").get(w,skill);
    return r?{revision:r.revision as number,digest:r.digest as string}:null;
  }
  #pin(w:string,skill:string,agent:string):Pin|null{
    const r=this.#db.prepare("SELECT revision,digest,enabled FROM main.pin WHERE workspace=? AND agent=? AND skill=?").get(w,agent,skill);
    return r?{revision:r.revision as number,digest:r.digest as string,enabled:r.enabled===1}:null;
  }
  #version(w:string,skill:string,digest:string):SkillDocument|null{
    const r=this.#db.prepare("SELECT title,markdown,tools FROM main.version WHERE workspace=? AND skill=? AND digest=?").get(w,skill,digest);
    if(!r)return null;
    const d=documentOf({title:r.title as string,markdown:r.markdown as string,declaredTools:JSON.parse(r.tools as string)});
    requireValue(sameHash(contentHash(d),digest));return d;
  }
  readHead(scope:SkillScope,skill:string):Head|null{
    const s=scopeOf(scope);requireValue(scalar(skill),"invalid");const t:Target={kind:"readHead",skill};
    return this.#transaction(()=>{this.#allowed(s,t);const r=this.#head(s.workspace,skill);this.#allowed(s,t);return r;});
  }
  readVersion(scope:SkillScope,skill:string,digest:string):SkillDocument|null{
    const s=scopeOf(scope);requireValue(scalar(skill)&&hash(digest),"invalid");const t:Target={kind:"readVersion",skill,digest};
    return this.#transaction(()=>{this.#allowed(s,t);const r=this.#version(s.workspace,skill,digest);this.#allowed(s,t);return r;});
  }
  readPin(scope:SkillScope,skill:string,agent:string):Pin|null{
    const s=scopeOf(scope);requireValue(scalar(skill)&&scalar(agent),"invalid");const t:Target={kind:"readPin",skill,agent};
    return this.#transaction(()=>{this.#allowed(s,t);const r=this.#pin(s.workspace,skill,agent);this.#allowed(s,t);return r;});
  }
  #preview(s:SkillScope,i:SkillIntent):SkillReview{
    this.#allowed(s,target(i));
    const current=i.kind==="version"?this.#head(s.workspace,i.skill):this.#pin(s.workspace,i.skill,i.agent);
    requireValue(i.kind==="version"?sameHead(current,i.expected):samePin(current as Pin|null,i.expected),"conflict");
    const digest=i.kind==="version"?contentHash(i.document):i.digest;
    if(i.kind==="pin")requireValue(this.#version(s.workspace,i.skill,i.digest));
    if(i.kind==="version")requireValue(!current||!sameHash(current.digest,digest),"conflict");
    else requireValue(!current||!sameHash(current.digest,digest)||(current as Pin).enabled!==i.enabled,"conflict");
    return {intent:i,digest:reviewHash(s,i),current,contentDigest:digest};
  }
  preview(scope:SkillScope,intent:SkillIntent):SkillReview{
    const s=scopeOf(scope),i=intentOf(intent);
    return this.#transaction(()=>{const r=this.#preview(s,i);this.#allowed(s,target(i));return r;});
  }
  #boundedCount(query:string,params:readonly string[],limit:number){
    const r=this.#db.prepare(query).get(...params)?.n;
    requireValue(typeof r==="number"&&r<limit,"capacity");
  }
  apply(scope:SkillScope,intent:SkillIntent,reviewId:string,reviewDigest:string,receiptKey:string):SkillReceipt{
    const s=scopeOf(scope),i=intentOf(intent),t=target(i),digest=reviewHash(s,i);
    requireValue(scalar(reviewId)&&scalar(receiptKey)&&hash(reviewDigest)&&sameHash(digest,reviewDigest),"invalid");
    return this.#transaction(()=>{
      this.#allowed(s,t);
      const replay=this.#db.prepare("SELECT review_id,intent_hash,result FROM main.receipt WHERE workspace=? AND member=? AND receipt_key=?").get(s.workspace,s.member,receiptKey);
      if(replay){
        requireValue(replay.review_id===reviewId&&typeof replay.intent_hash==="string"&&sameHash(replay.intent_hash,digest),"conflict");
        this.#allowed(s,t);return JSON.parse(replay.result as string) as SkillReceipt;
      }
      requireValue(!this.#db.prepare("SELECT 1 FROM main.receipt WHERE workspace=? AND member=? AND review_id=?").get(s.workspace,s.member,reviewId),"conflict");
      const p=this.#preview(s,i);this.#reviewed(s,reviewId,p.digest);
      this.#boundedCount("SELECT count(*) AS n FROM main.receipt WHERE workspace=?",[s.workspace],4096);
      const revision=(p.current?.revision??0)+1;requireValue(rev(revision),"capacity");
      let result:SkillReceipt;
      if(i.kind==="version"){
        if(!p.current)this.#boundedCount("SELECT count(*) AS n FROM main.head WHERE workspace=?",[s.workspace],128);
        const existing=this.#version(s.workspace,i.skill,p.contentDigest);
        if(existing){
          requireValue(existing.title===i.document.title&&existing.markdown===i.document.markdown&&JSON.stringify(existing.declaredTools)===JSON.stringify(i.document.declaredTools));
        }else{
          this.#boundedCount("SELECT count(*) AS n FROM main.version WHERE workspace=? AND skill=?",[s.workspace,i.skill],64);
          const tools=JSON.stringify(i.document.declaredTools),bytes=Buffer.byteLength(i.document.title)+Buffer.byteLength(i.document.markdown)+Buffer.byteLength(tools);
          const used=this.#db.prepare("SELECT coalesce(sum(bytes),0) AS n FROM main.version WHERE workspace=?").get(s.workspace)?.n;
          requireValue(typeof used==="number"&&used+bytes<=16*1024*1024,"capacity");
          this.#boundedCount("SELECT count(*) AS n FROM main.version WHERE workspace=?",[s.workspace],512);
          this.#db.prepare("INSERT INTO main.version VALUES(?,?,?,?,?,?,?)").run(s.workspace,i.skill,p.contentDigest,i.document.title,i.document.markdown,tools,bytes);
        }
        this.#db.prepare("INSERT INTO main.head VALUES(?,?,?,?) ON CONFLICT(workspace,skill) DO UPDATE SET revision=excluded.revision,digest=excluded.digest")
          .run(s.workspace,i.skill,revision,p.contentDigest);
        result={kind:i.kind,skill:i.skill,revision,digest:p.contentDigest};
      }else{
        if(!p.current)this.#boundedCount("SELECT count(*) AS n FROM main.pin WHERE workspace=?",[s.workspace],1024);
        this.#db.prepare("INSERT INTO main.pin VALUES(?,?,?,?,?,?) ON CONFLICT(workspace,agent,skill) DO UPDATE SET revision=excluded.revision,digest=excluded.digest,enabled=excluded.enabled")
          .run(s.workspace,i.agent,i.skill,revision,i.digest,i.enabled?1:0);
        result={kind:i.kind,skill:i.skill,agent:i.agent,revision,digest:i.digest,enabled:i.enabled};
      }
      this.#db.prepare("INSERT INTO main.receipt VALUES(?,?,?,?,?,?)").run(s.workspace,s.member,receiptKey,reviewId,digest,JSON.stringify(result));
      this.#allowed(s,t);this.#reviewed(s,reviewId,digest);return result;
    });
  }
}
