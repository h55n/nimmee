import { createHash,randomUUID } from 'node:crypto';
import { matchesDelegatedScope,type EffectiveDelegationSnapshot } from '../../../packages/core/src/delegated-policy.ts';
import { DelegationDatabase } from './store.ts';
import { ancestor,id,instant,integer,readKey,reads,request,root,scope as checkedScope,type Admission,
  type ReadRequirement,type Request,type Root,type RootPurpose,type Scope } from './spec.ts';

export type Broker=Readonly<{
  currentRoot(scope:Scope,rootId:string,purpose:RootPurpose):Root|null;
  admit(scope:Scope,request:Request):Admission|null;
  inspect(scope:Scope,details:Readonly<{rootId:string;planId:string;roomId:string;assigneeId:string}>):boolean;
  clock?:()=>number;
}>;
type Plan={id:string;parentId:string|null;agentId:string;depth:number;version:number;deadlineMs:number;
  brief:string;requestedReads:readonly ReadRequirement[]};
export type PlanView=Readonly<Plan&{rootId:string;roomId:string;requesterId:string;kind:'anchor'|'offer'}>;
export type Result=Readonly<{childId:string;parentVersion:number;replay:boolean}>;
type Anchor={facts:Root;accepted:number;last:number};

function text(raw:unknown):string{
  if(typeof raw!=='string')throw new Error('invalid_saved_record');
  return raw;
}

function hash(value:unknown):string{
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const unchanged=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

export class TaskDelegation{
  readonly #db:DelegationDatabase;
  readonly #broker:Broker;
  readonly #clock:()=>number;

  constructor(path:string,broker:Broker){
    if(!broker || ![broker.currentRoot,broker.admit,broker.inspect].every(v=>typeof v==='function') ||
      (broker.clock!==undefined && typeof broker.clock!=='function'))throw new TypeError('invalid_trusted_host');
    this.#db=new DelegationDatabase(path);
    this.#broker=broker;
    this.#clock=broker.clock??Date.now;
  }

  close():void{this.#db.close();}

  #now(last:number):number{
    const current=instant(this.#clock());
    if(current<last)throw new Error('clock_regression');
    return current;
  }

  #observeTerminal(facts:Root,current:number):void{
    this.#db.run('UPDATE root_anchor SET last_ms=? WHERE workspace=? AND root=? AND last_ms<?',
      current,facts.workspaceId,facts.rootId,current);
  }

  #root(s:Scope,rootId:string,purpose:RootPurpose):Anchor{
    const facts=root(this.#broker.currentRoot(s,rootId,purpose),s,rootId);
    const value=this.#db.get('SELECT facts,accepted,last_ms FROM root_anchor WHERE workspace=? AND root=?',s.workspaceId,rootId);
    if(!value)throw new Error('task_not_found');
    if(!unchanged(facts,JSON.parse(text(value.facts))))throw new Error('root_authority_changed');
    return {facts,accepted:integer(value.accepted,0,64),last:instant(value.last_ms)};
  }

  #find(facts:Root,planId:string):Plan{
    const v=this.#db.get(`SELECT id,parent,agent,depth,version,deadline_ms,brief,reads FROM plan
      WHERE workspace=? AND root=? AND id=?`,facts.workspaceId,facts.rootId,planId);
    if(!v)throw new Error('task_not_found');
    return {id:id(v.id),parentId:v.parent===null?null:id(v.parent),agentId:id(v.agent),depth:integer(v.depth,0,8),
      version:integer(v.version,0,8),deadlineMs:instant(v.deadline_ms),brief:text(v.brief),requestedReads:reads(JSON.parse(text(v.reads)))};
  }

  #chain(facts:Root,first:Plan):readonly Plan[]{
    const result=[first], seen=new Set([first.id]), agents=new Set([first.agentId]);
    let active=first;
    while(active.parentId!==null){
      if(result.length>=9 || seen.has(active.parentId))throw new Error('invalid_ancestry');
      const prev=this.#find(facts,active.parentId);
      if(active.depth!==prev.depth+1 || agents.has(prev.agentId))throw new Error('invalid_ancestry');
      result.push(prev);seen.add(prev.id);agents.add(prev.agentId);active=prev;
    }
    if(active.id!==facts.rootId || active.agentId!==facts.rootAgentId || active.depth!==0)
      throw new Error('invalid_ancestry');
    return result.reverse();
  }

  #proof(s:Scope,facts:Root,chain:readonly Plan[],req:Request,now:number):boolean{
    const proof=this.#broker.admit(s,req);
    if(!proof || proof.workspaceId!==s.workspaceId || proof.hostId!==s.hostId || proof.rootId!==facts.rootId ||
      proof.roomId!==facts.roomId || proof.requesterId!==facts.requesterId || proof.recipientId!==req.recipientId ||
      proof.policyRevision!==facts.policyRevision || typeof proof.available!=='boolean' || !Array.isArray(proof.ancestors) ||
      proof.ancestors.length!==chain.length || !Array.isArray(proof.snapshots) || proof.snapshots.length!==req.requestedReads.length)
      throw new Error('admission_not_authorized');
    const actual=chain.map(x=>({id:x.id,agentId:x.agentId}));
    if(!unchanged(actual,Array.from(proof.ancestors,ancestor)))throw new Error('admission_not_authorized');
    const agents=[facts.requesterId,...actual.map(x=>x.agentId),req.recipientId];
    if(new Set(agents).size!==agents.length)throw new Error('delegation_cycle');
    const ceilings=chain.map(p=>new Set(p.requestedReads.map(readKey)));
    for(let i=0;i<req.requestedReads.length;i++){
      const needed=req.requestedReads[i];
      const snapshot:EffectiveDelegationSnapshot|undefined=proof.snapshots[i];
      if(!snapshot || ceilings.some(ceiling=>!ceiling.has(readKey(needed))) ||
        !matchesDelegatedScope({workspaceId:s.workspaceId,hostId:s.hostId,revision:s.policyRevision,
          initiatorId:facts.requesterId,executorId:req.recipientId,scope:needed},snapshot,now) ||
        !unchanged(agents,snapshot.hops.map(h=>h.subjectId)))throw new Error('blocked_read_requirement');
    }
    return proof.available;
  }

  #result(facts:Root,plan:Plan):PlanView{
    return Object.freeze({...plan,rootId:facts.rootId,roomId:facts.roomId,requesterId:facts.requesterId,
      kind:plan.parentId===null?'anchor':'offer'});
  }

  registerRoot(rawScope:Scope,rootId:string):PlanView{
    const s=checkedScope(rawScope);id(rootId);
    const result=this.#db.write(():PlanView|'root_expired'=>{
      const facts=root(this.#broker.currentRoot(s,rootId,'register'),s,rootId);
      if(s.actorId!==facts.requesterId && s.actorId!==facts.rootAgentId)throw new Error('task_not_found');
      const stored=this.#db.get('SELECT facts,last_ms FROM root_anchor WHERE workspace=? AND root=?',s.workspaceId,rootId);
      if(stored && !unchanged(facts,JSON.parse(text(stored.facts))))throw new Error('root_authority_changed');
      const now=this.#now(stored?instant(stored.last_ms):0);
      if(now>=facts.deadlineMs){
        if(stored)this.#observeTerminal(facts,now);
        return 'root_expired';
      }
      if(stored)return this.#result(facts,this.#find(facts,rootId));
      this.#db.run('INSERT INTO root_anchor VALUES (?,?,?,?,?)',s.workspaceId,rootId,JSON.stringify(facts),0,now);
      this.#db.run('INSERT INTO plan VALUES (?,?,?,?,?,?,?,?,?,?)',s.workspaceId,rootId,rootId,null,facts.rootAgentId,0,0,
        facts.deadlineMs,'',JSON.stringify(facts.allowedReads));
      return this.#result(facts,this.#find(facts,rootId));
    });
    if(result==='root_expired')throw new Error(result);
    return result;
  }

  admit(rawScope:Scope,input:unknown):Result{
    const s=checkedScope(rawScope),req=request(input);
    const result=this.#db.write(():Result|'root_expired'|'plan_expired'=>{
      const {facts,accepted,last}=this.#root(s,req.rootId,'admit');
      const parent=this.#find(facts,req.parentId);
      if(parent.agentId!==s.actorId)throw new Error('task_not_found');
      const chain=this.#chain(facts,parent),now=this.#now(last);
      if(now>=facts.deadlineMs || chain.some(plan=>now>=plan.deadlineMs)){
        this.#observeTerminal(facts,now);
        return now>=facts.deadlineMs?'root_expired':'plan_expired';
      }
      const available=this.#proof(s,facts,chain,req,now);
      const key=[s.workspaceId,req.rootId,req.parentId,s.actorId,req.key] as const,signature=hash(req);
      const prior=this.#db.get('SELECT digest,child,parent_version FROM receipt WHERE workspace=? AND root=? AND parent=? AND actor=? AND key=?',...key);
      if(prior){
        if(prior.digest!==signature)throw new Error('key_reused');
        return Object.freeze({childId:id(prior.child),parentVersion:integer(prior.parent_version,1,8),replay:true});
      }
      if(!available)throw new Error('recipient_unavailable');
      if(parent.version!==req.expectedVersion)throw new Error('stale_parent_version');
      if(req.deadlineMs<=now || req.deadlineMs>parent.deadlineMs || req.deadlineMs>facts.deadlineMs)throw new Error('invalid_deadline');
      if(parent.depth>=facts.maxDepth)throw new Error('depth_limit');
      if(parent.version>=facts.maxFanout)throw new Error('fanout_limit');
      if(accepted>=facts.maxChildren)throw new Error('child_budget_exhausted');
      const childId=randomUUID(),parentVersion=parent.version+1;
      this.#db.run('INSERT INTO plan VALUES (?,?,?,?,?,?,?,?,?,?)',s.workspaceId,req.rootId,childId,parent.id,req.recipientId,
        parent.depth+1,0,req.deadlineMs,req.brief,JSON.stringify(req.requestedReads));
      this.#db.run('INSERT INTO offer VALUES (?,?,?,?,?)',s.workspaceId,req.rootId,childId,req.recipientId,now);
      this.#db.run('INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?)',...key,signature,childId,parentVersion);
      this.#db.run('UPDATE plan SET version=? WHERE workspace=? AND root=? AND id=?',parentVersion,s.workspaceId,req.rootId,parent.id);
      this.#db.run('UPDATE root_anchor SET accepted=?,last_ms=? WHERE workspace=? AND root=?',accepted+1,now,s.workspaceId,req.rootId);
      return Object.freeze({childId,parentVersion,replay:false});
    });
    if(typeof result==='string')throw new Error(result);
    return result;
  }

  inspect(rawScope:Scope,rootId:string,planId:string):PlanView{
    const s=checkedScope(rawScope);id(rootId);id(planId);
    return this.#db.read(()=>{
      const {facts,last}=this.#root(s,rootId,'inspect'),now=this.#now(last);
      if(now>=facts.deadlineMs)throw new Error('root_expired');
      const plan=this.#find(facts,planId),parent=plan.parentId?this.#find(facts,plan.parentId):undefined;
      if(s.actorId!==facts.requesterId && s.actorId!==plan.agentId && s.actorId!==parent?.agentId)
        throw new Error('task_not_found');
      if(this.#broker.inspect(s,Object.freeze({rootId,planId,roomId:facts.roomId,assigneeId:plan.agentId}))!==true)
        throw new Error('task_not_found');
      if(now>=plan.deadlineMs)throw new Error('plan_expired');
      if(parent){
        const offer=this.#db.get('SELECT recipient FROM offer WHERE workspace=? AND root=? AND id=?',s.workspaceId,rootId,planId);
        if(offer?.recipient!==plan.agentId)throw new Error('task_not_found');
      }
      return this.#result(facts,plan);
    });
  }
}
