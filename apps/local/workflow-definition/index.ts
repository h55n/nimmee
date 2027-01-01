import { attestation,command,digest,graph,hash,id,scope,whole,type Attestation,
  type Graph,type Reference,type Request,type Scope } from './graph.ts';
import { WorkflowDatabase } from './store.ts';

export type Operation=Request['kind']|'inspect';

export type Review=Readonly<{scope:Scope;workflowId:string;kind:Request['kind'];expected:number|null;
  fromRevision:number|null;digest:string;reviewId:string}>;

export type Broker=Readonly<{
  authorize(scope:Scope,workflowId:string,operation:Operation):boolean;
  visibleReference(scope:Scope,workflowId:string,reference:Reference):boolean;
  current(scope:Scope,workflowId:string,operation:Operation,references:readonly Reference[],review:Review|null):boolean;
  confirmReview(review:Review):boolean;
}>;

export type Version=Readonly<{revision:number;kind:Request['kind'];fromRevision:number|null;definitionDigest:string;graph:Graph}>;
export type Preview=Readonly<{next:Version;digest:string}>;
export type Result=Readonly<{revision:number;definitionDigest:string;replay:boolean}>;

export class WorkflowDefinitions{
  readonly #db:WorkflowDatabase;
  readonly #broker:Broker;
  constructor(path:string,broker:Broker){
    if(!broker || ![broker.authorize,broker.visibleReference,broker.current,broker.confirmReview].every(x=>typeof x==='function'))
      throw new TypeError('invalid_workflow_broker');
    this.#db=new WorkflowDatabase(path);this.#broker=broker;
  }
  close():void{this.#db.close();}

  #authorized(s:Scope,workflowId:string,operation:Operation):void{
    if(this.#broker.authorize(s,workflowId,operation)!==true)throw new Error('workflow_not_found');
  }

  #visible(s:Scope,workflowId:string,operation:Operation,g:Graph,review:Review|null=null):void{
    const seen=new Set<string>();
    const references:Reference[]=[];
    for(const n of g.nodes){
      if(n.kind==='entry')continue;
      const key=JSON.stringify([n.kind,n.refId]);
      if(seen.has(key))continue;
      const ref=Object.freeze({kind:n.kind,refId:n.refId});
      references.push(ref);
      if(this.#broker.visibleReference(s,workflowId,ref)!==true)
        throw new Error('workflow_reference_not_visible');
      seen.add(key);
    }
    if(this.#broker.current(s,workflowId,operation,Object.freeze(references),review)!==true)throw new Error('workflow_not_found');
  }

  #head(s:Scope,workflowId:string):number|null{
    const row=this.#db.get('SELECT owner,revision FROM workflow_head WHERE workspace=? AND workflow=?',s.workspaceId,workflowId);
    if(!row)return null;
    if(row.owner!==s.ownerId)throw new Error('workflow_not_found');
    return whole(row.revision,1);
  }

  #load(s:Scope,workflowId:string,revision:number):Version{
    const row=this.#db.get(`SELECT graph,digest,kind,from_revision FROM workflow_version
      WHERE workspace=? AND workflow=? AND revision=?`,s.workspaceId,workflowId,revision);
    if(!row)throw new Error('workflow_not_found');
    if(typeof row.graph!=='string' || !['create','edit','undo'].some(k=>k===row.kind))
      throw new Error('invalid_saved_workflow');
    const g=graph(JSON.parse(row.graph)),definitionDigest=hash(row.digest),kind=row.kind as Request['kind'];
    const fromRevision=kind==='undo'?whole(row.from_revision,1,revision-1):null;
    if(digest(g)!==definitionDigest || kind!=='undo' && row.from_revision!==null || (revision===1)!==(kind==='create'))
      throw new Error('invalid_saved_workflow');
    return Object.freeze({revision,kind,fromRevision,definitionDigest,graph:g});
  }

  #preview(s:Scope,req:Request,current:number|null):Preview{
    if(current!==req.expected)throw new Error('stale_workflow_revision');
    const g=req.kind==='undo'?this.#load(s,req.workflowId,req.fromRevision).graph:req.graph;
    const definitionDigest=digest(g);
    this.#visible(s,req.workflowId,req.kind,g);
    if(current!==null && this.#load(s,req.workflowId,current).definitionDigest===definitionDigest)
      throw new Error('unchanged_workflow');
    const next=Object.freeze({revision:whole((current??0)+1,1),kind:req.kind,
      fromRevision:req.kind==='undo'?req.fromRevision:null,definitionDigest,graph:g});
    return Object.freeze({next,digest:digest(['workflow-review:v1',s,req.workflowId,req.key,
      req.expected,next.revision,next.kind,next.fromRevision,definitionDigest])});
  }

  preview(rawScope:Scope,input:unknown):Preview{
    const s=scope(rawScope),req=command(input);
    return this.#db.read(()=>{
      this.#authorized(s,req.workflowId,req.kind);
      return this.#preview(s,req,this.#head(s,req.workflowId));
    });
  }

  apply(rawScope:Scope,input:unknown,approval:Attestation):Result{
    const s=scope(rawScope),req=command(input),att=attestation(approval);
    return this.#db.write(()=>{
      const {workspaceId,ownerId}=s,{workflowId,key}=req;
      this.#authorized(s,workflowId,req.kind);
      const current=this.#head(s,workflowId);
      const bound=digest(['workflow-receipt:v1',s,req,att]);
      const receipt=this.#db.get(`SELECT digest,revision FROM receipt
        WHERE workspace=? AND workflow=? AND owner=? AND key=?`,workspaceId,workflowId,ownerId,key);
      if(receipt){
        if(receipt.digest!==bound)throw new Error('workflow_key_reused');
        const prior=this.#load(s,workflowId,whole(receipt.revision,1));
        this.#visible(s,workflowId,req.kind,prior.graph);
        return Object.freeze({revision:prior.revision,definitionDigest:prior.definitionDigest,replay:true});
      }
      const {next,digest:previewDigest}=this.#preview(s,req,current);
      if(att.digest!==previewDigest)throw new Error('workflow_review_changed');
      const alreadyReviewed=this.#db.get('SELECT 1 FROM receipt WHERE workspace=? AND owner=? AND review_id=?',
        workspaceId,ownerId,att.id);
      if(alreadyReviewed)throw new Error('workflow_review_spent');
      const claim=Object.freeze({scope:s,workflowId,kind:req.kind,expected:req.expected,
        fromRevision:next.fromRevision,digest:previewDigest,reviewId:att.id});
      if(this.#broker.confirmReview(claim)!==true)throw new Error('workflow_review_required');
      this.#authorized(s,workflowId,req.kind);
      this.#visible(s,workflowId,req.kind,next.graph,claim);
      this.#db.run('INSERT INTO workflow_version VALUES (?,?,?,?,?,?,?)',workspaceId,workflowId,next.revision,
        JSON.stringify(next.graph),next.definitionDigest,next.kind,next.fromRevision);
      if(current===null)this.#db.run('INSERT INTO workflow_head VALUES (?,?,?,?)',workspaceId,workflowId,ownerId,next.revision);
      else this.#db.run('UPDATE workflow_head SET revision=? WHERE workspace=? AND workflow=? AND owner=? AND revision=?',
        next.revision,workspaceId,workflowId,ownerId,current);
      this.#db.run('INSERT INTO receipt VALUES (?,?,?,?,?,?,?)',
        workspaceId,workflowId,ownerId,key,bound,att.id,next.revision);
      return Object.freeze({revision:next.revision,definitionDigest:next.definitionDigest,replay:false});
    });
  }

  inspect(rawScope:Scope,workflowId:string,revision?:number):Version|null{
    const s=scope(rawScope),wid=id(workflowId);
    if(revision!==undefined)whole(revision,1);
    return this.#db.read(()=>{
      this.#authorized(s,wid,'inspect');
      const current=this.#head(s,wid);
      if(current===null || revision!==undefined && revision>current)return null;
      const version=this.#load(s,wid,revision??current);
      this.#visible(s,wid,'inspect',version.graph);
      return version;
    });
  }
}
