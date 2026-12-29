import { createHash } from 'node:crypto';
import { WorkDatabase } from './store.ts';
import { anchor,command,human,id,instant,integer,scope,snapshot,type Anchor,type Command,type Human,type Scope,type Snapshot,
  type State,type TaskProof } from './spec.ts';

type Operation='assign'|'respond'|'inspect';
export type Broker=Readonly<{
  currentTask(scope:Scope,taskId:string,operation:Operation):TaskProof|null;
  currentHuman(scope:Scope,task:Anchor,assigneeId:string):Human|null;
  evidence(scope:Scope,task:Anchor,targetId:string,refs:readonly string[]):boolean;
  clock?:()=>number;
}>;
export type Result=Readonly<{revision:number;generation:number;state:State;replay:boolean}>;
export type Inspection=Readonly<{task:Snapshot;overdue:boolean}>;
export type History=Readonly<{revision:number;generation:number;state:State;recordedAt:string}>;

const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

function json(raw:unknown):unknown{
  if(typeof raw!=='string')throw new Error('invalid_saved_record');
  return JSON.parse(raw);
}

export class HumanWork{
  readonly #db:WorkDatabase;
  readonly #broker:Broker;
  readonly #clock:()=>number;

  constructor(path:string,broker:Broker){
    if(!broker || ![broker.currentTask,broker.currentHuman,broker.evidence].every(fn=>typeof fn==='function') ||
      broker.clock!==undefined && typeof broker.clock!=='function')throw new TypeError('invalid_trusted_host');
    this.#db=new WorkDatabase(path);this.#broker=broker;this.#clock=broker.clock??Date.now;
  }

  close():void{this.#db.close();}

  #anchor(s:Scope,taskId:string,op:Operation):Anchor{
    return anchor(this.#broker.currentTask(s,taskId,op),s,taskId);
  }

  #key(a:Anchor){return [a.workspaceId,a.taskId] as const;}

  #decode(a:Anchor,raw:unknown):Snapshot{
    const x=snapshot(json(raw));
    if(x.taskId!==a.taskId || x.roomId!==a.roomId || x.ownerId!==a.ownerId || x.requesterId!==a.requesterId)
      throw new Error('invalid_saved_assignment');
    return x;
  }

  #current(a:Anchor):Snapshot|null{
    const row=this.#db.get(`SELECT h.anchor,h.v,t.snapshot FROM task_head h JOIN task_version t
      ON t.workspace=h.workspace AND t.task=h.task AND t.v=h.v WHERE h.workspace=? AND h.task=?`,...this.#key(a));
    if(!row)return null;
    if(row.anchor!==JSON.stringify(a))throw new Error('task_scope_changed');
    const record=this.#decode(a,row.snapshot);
    if(record.revision!==integer(row.v,1))throw new Error('invalid_saved_assignment');
    return record;
  }

  #currentHuman(s:Scope,a:Anchor,assigneeId:string):Human{
    return human(this.#broker.currentHuman(s,a,assigneeId),a,assigneeId);
  }

  #currentAssignment(s:Scope,a:Anchor,work:Snapshot|null):Snapshot{
    if(!work || s.actorId!==work.assigneeId)throw new Error('task_not_found');
    const member=this.#currentHuman(s,a,work.assigneeId);
    if(member.membershipRevision!==work.assigneeRevision || member.membershipRevision!==s.membershipRevision)
      throw new Error('assignment_scope_changed');
    return work;
  }

  #evidence(s:Scope,a:Anchor,target:string,refs:readonly string[]):void{
    if(refs.length && this.#broker.evidence(s,a,target,refs)!==true)throw new Error('evidence_not_authorized');
  }

  #publicResult(v:Snapshot,replay:boolean):Result{
    return Object.freeze({revision:v.revision,generation:v.generation,state:v.state,replay});
  }

  execute(rawScope:Scope,input:unknown):Result{
    const s=scope(rawScope),req=command(input);
    return this.#db.write(()=>{
      const ownerAction=req.kind==='offer' || req.kind==='reassign',a=this.#anchor(s,req.taskId,ownerAction?'assign':'respond');
      const old=this.#current(a);
      if(ownerAction){
        if(s.actorId!==a.ownerId)throw new Error('task_not_found');
      }else{
        const current=this.#currentAssignment(s,a,old);
        if(req.generation!==current.generation)throw new Error('stale_assignment_generation');
      }
      const key=[...this.#key(a),s.actorId,req.key] as const,digest=sha(req);
      const receipt=this.#db.get('SELECT digest,v FROM receipt WHERE workspace=? AND task=? AND actor=? AND key=?',...key);
      if(receipt){
        if(receipt.digest!==digest)throw new Error('key_reused');
        const prior=this.#db.get('SELECT snapshot FROM task_version WHERE workspace=? AND task=? AND v=?',
          ...this.#key(a),integer(receipt.v,1));
        if(!prior)throw new Error('invalid_saved_assignment');
        return this.#publicResult(this.#decode(a,prior.snapshot),true);
      }
      if((old?.revision??null)!==req.expected || (old?.generation??null)!==req.generation)
        throw new Error('stale_assignment_revision');
      const when=instant(this.#clock());
      const next=this.#next(s,a,old,req,when);
      this.#db.run('INSERT INTO task_version VALUES (?,?,?,?)',...this.#key(a),next.revision,JSON.stringify(next));
      this.#db.run(`INSERT INTO task_head VALUES (?,?,?,?) ON CONFLICT(workspace,task) DO UPDATE SET v=excluded.v`,
        ...this.#key(a),JSON.stringify(a),next.revision);
      this.#db.run('INSERT INTO receipt VALUES (?,?,?,?,?,?)',...key,digest,next.revision);
      return this.#publicResult(next,false);
    });
  }

  #next(s:Scope,a:Anchor,old:Snapshot|null,req:Command,when:string):Snapshot{
    if(req.kind==='offer' || req.kind==='reassign'){
      if(old?.state==='completed')throw new Error('invalid_transition');
      const member=this.#currentHuman(s,a,req.assigneeId);
      if(old?.assigneeId===member.id && old.assigneeRevision===member.membershipRevision)throw new Error('same_assignee');
      if(req.dueAt<=when)throw new Error('invalid_due_at');
      this.#evidence(s,a,member.id,req.evidence);
      const label=req.kind==='offer'?req.label:old?.label;
      if(label===undefined)throw new Error('task_not_found');
      return Object.freeze({taskId:a.taskId,roomId:a.roomId,ownerId:a.ownerId,requesterId:a.requesterId,assigneeId:member.id,
        assigneeRevision:member.membershipRevision,label,
        dueAt:req.dueAt,revision:integer((old?.revision??0)+1,1),generation:integer((old?.generation??0)+1,1),
        state:'offered',recordedAt:when,reason:null,assignmentEvidence:req.evidence,completionEvidence:Object.freeze([])});
    }
    if(!old)throw new Error('task_not_found');
    const next={...old,revision:integer(old.revision+1,1),recordedAt:when};
    if(req.kind==='accept'){
      if(old.state!=='offered' && old.state!=='blocked')throw new Error('invalid_transition');
      return Object.freeze({...next,state:'accepted',reason:null});
    }
    if(old.state!=='accepted')throw new Error('invalid_transition');
    if(req.kind==='block')return Object.freeze({...next,state:'blocked',reason:req.reason});
    this.#evidence(s,a,a.ownerId,req.evidence);
    return Object.freeze({...next,state:'completed',completionEvidence:req.evidence});
  }

  inspect(rawScope:Scope,taskId:string):Inspection|null{
    const s=scope(rawScope);id(taskId);
    return this.#db.read(()=>{
      const a=this.#anchor(s,taskId,'inspect'),current=this.#current(a);
      if(s.actorId!==a.ownerId)this.#currentAssignment(s,a,current);
      if(!current)return null;
      this.#evidence(s,a,s.actorId,Object.freeze([...current.assignmentEvidence,...current.completionEvidence]));
      return Object.freeze({task:current,overdue:current.state!=='completed' && instant(this.#clock())>current.dueAt});
    });
  }

  history(rawScope:Scope,taskId:string,after=0,limit=32):History[]{
    const s=scope(rawScope);id(taskId);integer(after,0);integer(limit,1,64);
    return this.#db.read(()=>{
      const a=this.#anchor(s,taskId,'inspect');
      if(s.actorId!==a.ownerId)throw new Error('task_not_found');
      this.#current(a);
      return this.#db.all('SELECT snapshot FROM task_version WHERE workspace=? AND task=? AND v>? ORDER BY v LIMIT ?',
        ...this.#key(a),after,limit).map(row=>{
        const v=this.#decode(a,row.snapshot);
        return Object.freeze({revision:v.revision,generation:v.generation,state:v.state,recordedAt:v.recordedAt});
      });
    });
  }
}
