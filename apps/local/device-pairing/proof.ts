import {DatabaseSync} from "node:sqlite";
import {createHash,createPublicKey,randomBytes,randomUUID,timingSafeEqual,verify,type KeyObject} from "node:crypto";

export type PairScope=Readonly<{workspace:string;member:string;confirmer:string;epoch:number;revision:number}>;
export type Challenge=Readonly<{scope:PairScope;challengeId:string;candidateDevice:string;candidateKey:string;keyFingerprint:string;
  token:string;reviewDigest:string;expiresAt:number}>;
export type PairReceipt=Readonly<{challengeId:string;candidateDevice:string;keyFingerprint:string;reviewDigest:string;verifiedAt:number;receiptDigest:string}>;
type Row={id:string;workspace:string;member:string;confirmer:string;epoch:number;revision:number;candidate:string;candidate_key:string;
  key_hash:string;token_hash:string;review_hash:string;expires:number;status:string;verified_at:number|null;receipt_hash:string|null};
type Failure="invalid"|"unavailable"|"capacity"|"incompatible_database"|"private_database_required"|"clock_regression";
export class PairingError extends Error {
  readonly code:Failure;
  constructor(code:Failure){super("Pairing proof "+code);this.name="PairingError";this.code=code;}
}
function need(ok:unknown,code:Failure="unavailable"):asserts ok{if(!ok)throw new PairingError(code);}
const amount=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const id=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=512&&Array.from(v).length<=256&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v);
const hex=(v:unknown):v is string=>typeof v==="string"&&v.length===64&&!/[^0-9a-f]/.test(v);
const sha=(v:Buffer|string)=>createHash("sha256").update(v).digest("hex");
function sameHash(a:string,b:string):boolean{
  return hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));
}
function b64(v:unknown,n:number):Buffer{
  need(typeof v==="string"&&v.length===Math.ceil(n*8/6)&&!/[^A-Za-z0-9_-]/.test(v),"invalid");
  const decoded=Buffer.from(v,"base64url");
  need(decoded.length===n&&decoded.toString("base64url")===v,"invalid");return decoded;
}
function key(v:unknown):{publicKey:KeyObject;fingerprint:string}{
  try {
    const der=b64(v,44),k=createPublicKey({key:der,format:"der",type:"spki"});
    need(k.asymmetricKeyType==="ed25519"&&Buffer.from(k.export({format:"der",type:"spki"})).equals(der),"invalid");
    return {publicKey:k,fingerprint:sha(der)};
  }catch{throw new PairingError("invalid");}
}
function validScope(s:PairScope){
  need(s&&id(s.workspace)&&id(s.member)&&id(s.confirmer)&&amount(s.epoch)&&s.epoch>0&&amount(s.revision)&&s.revision>0,"invalid");
}
const parts=(s:PairScope)=>[s.workspace,s.member,s.confirmer,s.epoch,s.revision] as const;
const canonical=(v:readonly unknown[])=>Buffer.from(JSON.stringify(v),"utf8");
const review=(s:PairScope,challengeId:string,candidate:string,fingerprint:string,tokenHash:string,expires:number)=>
  sha(canonical(["nimmee-pair-review-v1",...parts(s),challengeId,candidate,fingerprint,tokenHash,expires]));
function proofBytes(s:PairScope,challengeId:string,candidate:string,fingerprint:string,reviewDigest:string,expires:number,token:string){
  return canonical(["nimmee-pair-possession-v1",...parts(s),challengeId,candidate,fingerprint,reviewDigest,expires,token]);
}
export function signingBytes(c:Challenge):Buffer{
  need(c&&id(c.challengeId)&&id(c.candidateDevice)&&c.candidateDevice!==c.scope?.confirmer&&hex(c.reviewDigest)&&amount(c.expiresAt),"invalid");
  validScope(c.scope);const k=key(c.candidateKey),tokenHash=sha(b64(c.token,32));
  need(sameHash(c.keyFingerprint,k.fingerprint)&&sameHash(c.reviewDigest,review(c.scope,c.challengeId,c.candidateDevice,k.fingerprint,tokenHash,c.expiresAt)),"invalid");
  return proofBytes(c.scope,c.challengeId,c.candidateDevice,k.fingerprint,c.reviewDigest,c.expiresAt,c.token);
}

const appId=0x4e505246,ttlMs=120_000;
const schema=`
CREATE TABLE clock(singleton INTEGER PRIMARY KEY CHECK(singleton=1),ms INTEGER NOT NULL CHECK(ms>=0)) STRICT;
INSERT INTO clock VALUES(1,0);
CREATE TABLE authority(workspace TEXT NOT NULL,member TEXT NOT NULL,confirmer TEXT NOT NULL,epoch INTEGER NOT NULL,
 revision INTEGER NOT NULL,active INTEGER NOT NULL CHECK(active IN(0,1)),PRIMARY KEY(workspace,member,confirmer)) STRICT;
CREATE TABLE challenge(
 id TEXT PRIMARY KEY,workspace TEXT NOT NULL,member TEXT NOT NULL,confirmer TEXT NOT NULL,epoch INTEGER NOT NULL,revision INTEGER NOT NULL,
 candidate TEXT NOT NULL,candidate_key TEXT NOT NULL,key_hash TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,review_hash TEXT NOT NULL,
 expires INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN('pending','confirmed','verified','revoked','expired')),
 verified_at INTEGER,receipt_hash TEXT UNIQUE,
 FOREIGN KEY(workspace,member,confirmer) REFERENCES authority(workspace,member,confirmer),
 CHECK((status='verified' AND verified_at IS NOT NULL AND receipt_hash IS NOT NULL) OR
       (status<>'verified' AND verified_at IS NULL AND receipt_hash IS NULL))
) STRICT;
CREATE UNIQUE INDEX candidate_scope ON challenge(workspace,epoch,candidate) WHERE status IN('pending','confirmed','verified');
CREATE UNIQUE INDEX public_key_scope ON challenge(workspace,epoch,key_hash) WHERE status IN('pending','confirmed','verified');
CREATE INDEX member_history ON challenge(workspace,member,confirmer,epoch,revision,status);
`;

export class PairingProofStore {
  readonly #db:DatabaseSync;
  readonly #clock:()=>number;
  #failed=false;
  constructor(db:DatabaseSync,clock:()=>number){
    this.#db=db;this.#clock=clock;
    need(db.prepare("PRAGMA database_list").all().every(x=>x.name==="main"),"private_database_required");
    this.#transaction(()=>{
      const application=db.prepare("PRAGMA main.application_id").get()?.application_id,version=db.prepare("PRAGMA main.user_version").get()?.user_version;
      const rows=db.prepare("SELECT sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();
      if(application===appId&&version===1){
        const expected=schema.split(";").map(x=>x.trim()).filter(x=>x.startsWith("CREATE ")).sort(),actual=rows.map(x=>x.sql).sort();
        need(actual.length===expected.length&&actual.every((x,i)=>x===expected[i]),"incompatible_database");return;
      }
      need(application===0&&version===0&&rows.length===0,"incompatible_database");
      db.exec(schema);db.exec("PRAGMA main.application_id="+appId+"; PRAGMA main.user_version=1");
    });
    db.exec("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA main.journal_mode=WAL; PRAGMA main.synchronous=FULL");
  }
  #transaction<T>(fn:()=>T):T {
    need(!this.#failed);let started=false;
    try{this.#db.exec("BEGIN IMMEDIATE");started=true;const result=fn();this.#db.exec("COMMIT");started=false;return result;}
    catch(e){if(started)try{this.#db.exec("ROLLBACK");}catch{this.#failed=true;}
      if(e instanceof PairingError)throw e;throw new PairingError("unavailable");}
  }
  #time(){
    const now=this.#clock(),floor=this.#db.prepare("SELECT ms FROM clock WHERE singleton=1").get()?.ms;
    need(amount(now)&&now<=Number.MAX_SAFE_INTEGER-ttlMs&&amount(floor)&&now>=floor,"clock_regression");
    this.#db.prepare("UPDATE clock SET ms=? WHERE singleton=1").run(now);return now;
  }
  #current(s:PairScope){
    validScope(s);
    const row=this.#db.prepare("SELECT epoch,revision,active FROM authority WHERE workspace=? AND member=? AND confirmer=?")
      .get(s.workspace,s.member,s.confirmer);
    need(row?.epoch===s.epoch&&row.revision===s.revision&&row.active===1);
  }
  #row(s:PairScope,challengeId:string):Row{
    need(id(challengeId),"invalid");this.#current(s);
    const row=this.#db.prepare("SELECT * FROM challenge WHERE id=? AND workspace=? AND member=? AND confirmer=? AND epoch=? AND revision=?")
      .get(challengeId,...parts(s));
    need(row);return row as Row;
  }

  // A trusted enrollment/authorization broker updates its local mirror. Not an authentication API.
  installScope(s:PairScope,active:boolean){
    validScope(s);need(typeof active==="boolean","invalid");
    this.#transaction(()=>{
      const old=this.#db.prepare("SELECT epoch,revision,active FROM authority WHERE workspace=? AND member=? AND confirmer=?")
        .get(s.workspace,s.member,s.confirmer);
      if(!old){
        this.#db.prepare("INSERT INTO authority VALUES(?,?,?,?,?,?)").run(...parts(s),active?1:0);return;
      }
      if(old.epoch===s.epoch&&old.revision===s.revision&&old.active===(active?1:0))return;
      need(amount(old.epoch)&&amount(old.revision)&&(s.epoch>old.epoch||(s.epoch===old.epoch&&s.revision>old.revision)));
      this.#time();
      this.#db.prepare("UPDATE authority SET epoch=?,revision=?,active=? WHERE workspace=? AND member=? AND confirmer=?")
        .run(s.epoch,s.revision,active?1:0,s.workspace,s.member,s.confirmer);
      this.#db.prepare("UPDATE challenge SET status='revoked' WHERE workspace=? AND member=? AND confirmer=? AND status IN('pending','confirmed')")
        .run(s.workspace,s.member,s.confirmer);
    });
  }
  revokeScope(s:PairScope){
    this.#transaction(()=>{
      this.#current(s);this.#time();
      this.#db.prepare("UPDATE authority SET active=0 WHERE workspace=? AND member=? AND confirmer=?").run(s.workspace,s.member,s.confirmer);
      this.#db.prepare("UPDATE challenge SET status='revoked' WHERE workspace=? AND member=? AND confirmer=? AND status IN('pending','confirmed')")
        .run(s.workspace,s.member,s.confirmer);
    });
  }
  begin(s:PairScope,candidateDevice:string,candidateKey:string):Challenge{
    validScope(s);need(id(candidateDevice)&&candidateDevice!==s.confirmer,"invalid");const k=key(candidateKey);
    return this.#transaction(()=>{
      this.#current(s);const now=this.#time();
      this.#db.prepare("UPDATE challenge SET status='expired' WHERE workspace=? AND epoch=? AND expires<=? AND status IN('pending','confirmed')")
        .run(s.workspace,s.epoch,now);
      const total=this.#db.prepare("SELECT count(*) AS n FROM challenge WHERE workspace=? AND member=? AND confirmer=?")
        .get(s.workspace,s.member,s.confirmer)?.n;
      const live=this.#db.prepare("SELECT count(*) AS n FROM challenge WHERE workspace=? AND member=? AND confirmer=? AND epoch=? AND revision=? AND status IN('pending','confirmed')")
        .get(...parts(s))?.n;
      need(amount(total)&&amount(live)&&total<128&&live<8,"capacity");
      const challengeId=randomUUID(),token=randomBytes(32).toString("base64url"),expiresAt=now+ttlMs,tokenHash=sha(b64(token,32));
      const reviewDigest=review(s,challengeId,candidateDevice,k.fingerprint,tokenHash,expiresAt);
      this.#db.prepare("INSERT INTO challenge VALUES(?,?,?,?,?,?,?,?,?,?,?,?, 'pending', NULL,NULL)")
        .run(challengeId,...parts(s),candidateDevice,candidateKey,k.fingerprint,tokenHash,reviewDigest,expiresAt);
      return {scope:{...s},challengeId,candidateDevice,candidateKey,keyFingerprint:k.fingerprint,token,reviewDigest,expiresAt};
    });
  }
  inspectChallenge(s:PairScope,challengeId:string) {
    return this.#transaction(()=>{
      const r=this.#row(s,challengeId),now=this.#time();
      const status=(r.status==="pending"||r.status==="confirmed")&&now>=r.expires?"expired":r.status;
      return {challengeId:r.id,candidateDevice:r.candidate,keyFingerprint:r.key_hash,reviewDigest:r.review_hash,expiresAt:r.expires,status};
    });
  }
  confirm(s:PairScope,challengeId:string,reviewedDigest:string){
    need(hex(reviewedDigest),"invalid");
    this.#transaction(()=>{
      const r=this.#row(s,challengeId),now=this.#time();
      need(now<r.expires&&sameHash(r.review_hash,reviewedDigest)&&(r.status==="pending"||r.status==="confirmed"));
      if(r.status==="pending")this.#db.prepare("UPDATE challenge SET status='confirmed' WHERE id=?").run(r.id);
    });
  }
  revoke(s:PairScope,challengeId:string){
    this.#transaction(()=>{
      const r=this.#row(s,challengeId);this.#time();
      need(r.status==="pending"||r.status==="confirmed"||r.status==="revoked");
      this.#db.prepare("UPDATE challenge SET status='revoked' WHERE id=?").run(r.id);
    });
  }
  #receipt(r:Row):PairReceipt {
    need(r.status==="verified"&&amount(r.verified_at)&&hex(r.receipt_hash));
    return {challengeId:r.id,candidateDevice:r.candidate,keyFingerprint:r.key_hash,reviewDigest:r.review_hash,
      verifiedAt:r.verified_at,receiptDigest:r.receipt_hash};
  }
  consume(s:PairScope,challengeId:string,token:string,signature:string):PairReceipt{
    let tokenHash:string,sig:Buffer;
    try{tokenHash=sha(b64(token,32));sig=b64(signature,64);}catch{throw new PairingError("unavailable");}
    return this.#transaction(()=>{
      const r=this.#row(s,challengeId),now=this.#time();
      need(r.status==="confirmed"&&now<r.expires&&sameHash(r.token_hash,tokenHash));
      const k=key(r.candidate_key);
      need(sameHash(k.fingerprint,r.key_hash)&&sameHash(r.review_hash,review(s,r.id,r.candidate,r.key_hash,r.token_hash,r.expires)));
      need(verify(null,proofBytes(s,r.id,r.candidate,r.key_hash,r.review_hash,r.expires,token),k.publicKey,sig));
      const receiptHash=sha(canonical(["nimmee-pair-receipt-v1",r.review_hash,now]));
      const result=this.#db.prepare("UPDATE challenge SET status='verified',verified_at=?,receipt_hash=? WHERE id=? AND status='confirmed'")
        .run(now,receiptHash,r.id);
      need(result.changes===1);
      return this.#receipt({...r,status:"verified",verified_at:now,receipt_hash:receiptHash});
    });
  }
  inspectReceipt(s:PairScope,challengeId:string):PairReceipt{
    return this.#transaction(()=>this.#receipt(this.#row(s,challengeId)));
  }
}
