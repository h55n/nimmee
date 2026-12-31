import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {readQuestion,questionReview,type Answer,type Question,type Scope,type Submission} from '../../../packages/ui/routine-question-review/model.ts';

type FixtureActor=Readonly<{id:string;workspace:string;task:string}>;
type Receipt=Readonly<Submission & {kind:'fixture-recorded';actor:string;receiptId:string;recordedAt:string}>;
type Snapshot=Readonly<{kind:'pending';question:Question}|{kind:'recorded';question:Question;receipt:Receipt}>;
const fail=()=>{throw Error('Private fixture question unavailable.');};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,96}$/.test(v);
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function validateActor(a:FixtureActor){if(!id(a.id)||!id(a.workspace)||!id(a.task))fail();}
function submission(raw:unknown,q:Question):Submission{
 if(!exact(raw,['workspace','task','id','revision','answer'])||raw.workspace!==q.workspace||raw.task!==q.task||raw.id!==q.id||raw.revision!==q.revision)throw Error('Current scoped question required.');
 const a=raw.answer;let answer:Answer;
 if(q.kind==='choice'){
  if(!exact(a,['kind','choiceId'])||a.kind!=='choice'||typeof a.choiceId!=='string'||!q.choices.some(c=>c.id===a.choiceId))throw Error('Current typed choice required.');
  answer={kind:'choice',choiceId:a.choiceId};
 }else{
  if(!exact(a,['kind','text'])||a.kind!=='text'||typeof a.text!=='string'||a.text!==a.text.trim()||!a.text||a.text.length>500||/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u.test(a.text))throw Error('Current typed text required.');
  answer={kind:'text',text:a.text};
 }
 return {workspace:q.workspace,task:q.task,id:q.id,revision:q.revision,answer};
}
const digest=(s:Submission)=>createHash('sha256').update(JSON.stringify(s)).digest('hex');
const schema=`
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=2500;
CREATE TABLE IF NOT EXISTS fixture_questions(workspace TEXT NOT NULL,task TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,actor TEXT NOT NULL,payload TEXT NOT NULL, PRIMARY KEY(workspace,task,id,revision));
CREATE TABLE IF NOT EXISTS fixture_current(workspace TEXT NOT NULL,task TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,actor TEXT NOT NULL,active INTEGER NOT NULL CHECK(active IN(0,1)), PRIMARY KEY(workspace,task,id),FOREIGN KEY(workspace,task,id,revision) REFERENCES fixture_questions(workspace,task,id,revision));
CREATE TABLE IF NOT EXISTS fixture_receipts(workspace TEXT NOT NULL,task TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,actor TEXT NOT NULL,digest TEXT NOT NULL,receipt TEXT NOT NULL,PRIMARY KEY(workspace,task,id,revision),FOREIGN KEY(workspace,task,id,revision) REFERENCES fixture_questions(workspace,task,id,revision));
`;
/** Only caller-created disposable test database, synthetic authority; no service, credentials, task runner or resume primitive. */
export function createQuestionFixture(db:DatabaseSync){
 db.exec(schema);
 function tx<T>(fn:()=>T):T{db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}}
 function current(a:FixtureActor,qid:string){
  validateActor(a);if(!id(qid))return fail();
  const r=db.prepare('SELECT c.actor,c.active,c.revision,q.payload FROM fixture_current c JOIN fixture_questions q USING(workspace,task,id,revision) WHERE c.workspace=? AND c.task=? AND c.id=? AND c.active=1 AND c.actor=?').get(a.workspace,a.task,qid,a.id);
  if(!r||typeof r.payload!=='string')return fail();
  const q=readQuestion(JSON.parse(r.payload),a);if(!q||q.id!==qid||q.revision!==r.revision)return fail();
  return q;
 }
 function receipt(q:Question,a:FixtureActor){const r=db.prepare('SELECT digest,receipt FROM fixture_receipts WHERE workspace=? AND task=? AND id=? AND revision=? AND actor=?').get(q.workspace,q.task,q.id,q.revision,a.id);
  if(!r)return undefined;
  if(typeof r.receipt!=='string'||typeof r.digest!=='string')return fail();
  const stored=JSON.parse(r.receipt) as Receipt;
  const s=submission({workspace:stored.workspace,task:stored.task,id:stored.id,revision:stored.revision,answer:stored.answer},q);
  if(stored.kind!=='fixture-recorded'||stored.actor!==a.id||!id(stored.receiptId)||!Number.isFinite(Date.parse(stored.recordedAt))||digest(s)!==r.digest)return fail();
  return {receipt:stored,digest:r.digest};
 }
 function read(a:FixtureActor,qid:string):Snapshot{return tx(()=>{const question=current(a,qid),prior=receipt(question,a);return prior?{kind:'recorded',question,receipt:prior.receipt}:{kind:'pending',question};});}
 function record(a:FixtureActor,raw:unknown):Receipt{return tx(()=>{
  if(!exact(raw,['workspace','task','id','revision','answer'])||!id(raw.id))return fail();
  const q=current(a,raw.id),s=submission(raw,q),fingerprint=digest(s),prior=receipt(q,a);
  if(prior){if(prior.digest!==fingerprint)throw Error('Different answer already recorded.');return prior.receipt;}
  const result:Receipt={...s,kind:'fixture-recorded',actor:a.id,receiptId:randomUUID(),recordedAt:new Date().toISOString()};
  db.prepare('INSERT INTO fixture_receipts VALUES(?,?,?,?,?,?,?)').run(q.workspace,q.task,q.id,q.revision,a.id,fingerprint,JSON.stringify(result));return result;
 });}
 // Test provisioners are separate from a session host; not client-submitted commands.
 return {
  provision(a:FixtureActor,raw:unknown){return tx(()=>{validateActor(a);const q=readQuestion(raw,a);if(!q)return fail();
   const prior=db.prepare('SELECT revision,actor,active FROM fixture_current WHERE workspace=? AND task=? AND id=?').get(q.workspace,q.task,q.id);
   if(prior&&(prior.actor!==a.id||prior.active!==1||BigInt(q.revision)<=BigInt(String(prior.revision))))return fail();
   db.prepare('INSERT INTO fixture_questions VALUES(?,?,?,?,?,?)').run(q.workspace,q.task,q.id,q.revision,a.id,JSON.stringify(q));
   db.prepare('INSERT INTO fixture_current VALUES(?,?,?,?,?,1) ON CONFLICT(workspace,task,id) DO UPDATE SET revision=excluded.revision').run(q.workspace,q.task,q.id,q.revision,a.id);
  });},
  revoke(a:FixtureActor,qid:string){return tx(()=>{const q=current(a,qid);db.prepare('UPDATE fixture_current SET active=0 WHERE workspace=? AND task=? AND id=? AND actor=?').run(q.workspace,q.task,q.id,a.id);});},
  openSession(actor:FixtureActor,observer?:(receipt:Receipt)=>Promise<unknown>){
   validateActor(actor);const a=Object.freeze({...actor});let selected:Scope|undefined,activeId:string|undefined,online=true,closed=false;
   const model=questionReview(async raw=>{
    if(!online||closed||!selected||raw.workspace!==a.workspace||raw.task!==a.task||raw.id!==activeId)return fail();
    const r=record(a,raw);if(observer)await observer(r);
    if(closed||!online||!selected||raw.id!==activeId)return fail();
    const check=read(a,raw.id);if(check.kind!=='recorded'||check.receipt.receiptId!==r.receiptId)return fail();return check.receipt;
   });
   return {
    select(scope:Scope,qid:string){
     selected=undefined;activeId=undefined;model.select();
     if(closed||!online||scope.workspace!==a.workspace||scope.task!==a.task)return fail();
     const view=read(a,qid);selected=Object.freeze({...scope});activeId=qid;
     if(view.kind==='pending'){const selection=model.select(selected);if(!selection||!model.install(selection,view.question))return fail();}
     return view;
    },
    refresh(){
     const target=selected,qid=activeId;selected=undefined;activeId=undefined;model.select();
     if(closed||!online||!qid||!target)return fail();
     const view=read(a,qid);
     if(view.kind==='pending'){const selection=model.select(target);if(!selection||!model.install(selection,view.question)){model.select();return fail();}}
     selected=target;activeId=qid;return view;
    },
    edit:model.edit,review:model.review,cancel:model.cancel,confirm:model.confirm,
    state:model.read,
    setOnline(value:boolean){if(online===value)return;online=value;selected=undefined;activeId=undefined;model.setOnline(value);},
    close(){closed=true;selected=undefined;activeId=undefined;model.select();},
   };
  },
  // Exact current fixture receipt read for independent recovery clients, never resume a task.
  read,
 };
}
