import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { inspectMemoryFile } from '../memory-file.ts';
import { command,controls,hash,id,numeric,ordinal,review,scope,source,status,type Command,type Controls,
  type Evidence,type Operation,type Scope,type Source,type Status } from './spec.ts';
import { ReviewDatabase } from './store.ts';

export type Broker=Readonly<{
  allow(scope:Scope,operation:Operation,noteId:string|null):boolean;
  currentSource(scope:Scope,noteId:string,operation:'review'|'recall'):Source|null;
  borrow(scope:Scope,noteId:string,operation:'review'|'recall'):Promise<{source:Source;handle:FileHandle}>;
  confirms(scope:Scope,noteId:string,reviewId:string,reviewDigest:string):boolean;
}>;
export type Revision=Readonly<{noteId:string;revision:number;status:Status;reference:Evidence}>;
export type Preview=Readonly<{revision:Revision;reviewDigest:string}>;
export type Result=Readonly<{revision:number;status:Status;replay:boolean}>;
export type Settings=Readonly<{revision:number;controls:Controls}>;

const limit=64*1024;
const defaults=Object.freeze({recall:false,maintenance:false,tools:false,logging:false});
const sha=(raw:unknown)=>createHash('sha256').update(JSON.stringify(raw)).digest('hex');
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

function bit(raw:unknown):boolean{
  if(raw===0)return false;
  if(raw===1)return true;
  throw new Error('invalid_saved_control');
}

export class MemoryReview{
  readonly #db:ReviewDatabase;
  readonly #broker:Broker;

  constructor(path:string,broker:Broker){
    if(!broker || ![broker.allow,broker.currentSource,broker.borrow,broker.confirms].every(f=>typeof f==='function'))
      throw new TypeError('invalid_trusted_host');
    this.#db=new ReviewDatabase(path);
    this.#broker=broker;
  }

  close():void{this.#db.close();}

  #key(s:Scope){return [s.workspaceId,s.agentId,s.ownerId] as const;}
  #allowed(s:Scope,op:Operation,note:string|null):boolean{
    try{return this.#broker.allow(s,op,note)===true;}catch{return false;}
  }

  #permit(s:Scope,op:Operation,note:string|null):void{
    if(!this.#allowed(s,op,note))throw new Error('not_authorized');
  }

  #currentSource(s:Scope,noteId:string,op:'review'|'recall'):Source{
    this.#permit(s,op,noteId);
    try{return source(this.#broker.currentSource(s,noteId,op),s,noteId);}
    catch{throw new Error('note_source_unavailable');}
  }

  async #observe(s:Scope,noteId:string,op:'review'|'recall'):Promise<Evidence>{
    const first=this.#currentSource(s,noteId,op);
    let borrowed:{source:Source;handle:FileHandle};
    try{borrowed=await this.#broker.borrow(s,noteId,op);}
    catch{throw new Error('note_source_unavailable');}
    if(!borrowed || typeof borrowed!=='object')throw new Error('note_source_unavailable');
    const chosen=source(borrowed.source,s,noteId);
    if(!same(first,chosen) || !same(first,this.#currentSource(s,noteId,op)))throw new Error('note_source_changed');
    const {contentSha256,bytes}=await inspectMemoryFile(borrowed.handle,limit);
    if(!same(first,this.#currentSource(s,noteId,op)))throw new Error('note_source_changed');
    return Object.freeze({sourceId:first.sourceId,generation:first.generation,contentSha256,bytes});
  }

  #matchSource(s:Scope,noteId:string,op:'review'|'recall',observed:Evidence):void{
    const current=this.#currentSource(s,noteId,op);
    if(current.sourceId!==observed.sourceId || current.generation!==observed.generation)throw new Error('note_source_changed');
  }

  #find(s:Scope,noteId:string):Revision|null{
    const r=this.#db.get(`SELECT v.v,v.status,v.source,v.generation,v.sha256,v.bytes FROM note_head h JOIN note_revision v
      ON v.workspace=h.workspace AND v.agent=h.agent AND v.owner=h.owner AND v.note=h.note AND v.v=h.v
      WHERE h.workspace=? AND h.agent=? AND h.owner=? AND h.note=?`,...this.#key(s),noteId);
    if(!r)return null;
    return Object.freeze({noteId,revision:numeric(r.v,1),status:status(r.status),reference:Object.freeze({
      sourceId:id(r.source),generation:ordinal(r.generation),contentSha256:hash(r.sha256),bytes:numeric(r.bytes,0,limit),
    })});
  }

  #basis(s:Scope,c:Command):Revision|null{
    this.#permit(s,'review',c.noteId);
    const old=this.#find(s,c.noteId);
    if((old?.revision??null)!==c.expected)throw new Error('stale_review_revision');
    return old;
  }

  #planned(s:Scope,c:Command,old:Revision|null,observed:Evidence|null):Preview{
    let next:Revision;
    if(c.action==='stage'){
      if(old || !observed)throw new Error('invalid_candidate');
      next=Object.freeze({noteId:c.noteId,revision:1,status:'candidate',reference:observed});
    }else{
      if(!old)throw new Error('note_not_found');
      let newStatus:Status,ref:Evidence;
      if(c.action==='archive'){
        if(old.status==='archived')throw new Error('invalid_review_transition');
        newStatus='archived';ref=old.reference;
      }else{
        if(!observed || observed.sourceId!==old.reference.sourceId ||
          BigInt(observed.generation)<BigInt(old.reference.generation))throw new Error('note_source_changed');
        if(c.action==='correct'){
          if(same(old.reference,observed))throw new Error('note_unchanged');
          newStatus=old.status==='archived'?'archived':old.status==='candidate'?'candidate':'corrected';
        }else{
          if(c.action==='promote' && old.status!=='candidate' || c.action==='restore' && old.status!=='archived')
            throw new Error('invalid_review_transition');
          if(!same(old.reference,observed))throw new Error('reviewed_bytes_changed');
          newStatus='reviewed';
        }
        ref=observed;
      }
      next=Object.freeze({noteId:c.noteId,revision:numeric(old.revision+1,2),status:newStatus,reference:ref});
    }
    return Object.freeze({revision:next,reviewDigest:sha(['memory-review-v1',s,c,old,next])});
  }

  async preview(rawScope:Scope,input:unknown):Promise<Preview>{
    const s=scope(rawScope),c=command(input),old=this.#db.read(()=>this.#basis(s,c));
    const observed=c.action==='archive'?null:await this.#observe(s,c.noteId,'review');
    return this.#db.read(()=>{
      const current=this.#basis(s,c);
      if(!same(old,current))throw new Error('stale_review_revision');
      if(observed)this.#matchSource(s,c.noteId,'review',observed);
      return this.#planned(s,c,current,observed);
    });
  }

  #receipt(s:Scope,c:Command,digest:string):Result|null{
    this.#permit(s,'review',c.noteId);
    const r=this.#db.get('SELECT digest,v,status FROM receipt WHERE workspace=? AND agent=? AND owner=? AND note=? AND key=?',
      ...this.#key(s),c.noteId,c.key);
    if(!r)return null;
    if(r.digest!==digest)throw new Error('key_reused');
    return Object.freeze({revision:numeric(r.v,1),status:status(r.status),replay:true});
  }

  async apply(rawScope:Scope,input:unknown,proof?:unknown):Promise<Result>{
    const s=scope(rawScope),c=command(input);
    if(c.action==='stage' && proof!==undefined)throw new TypeError('unexpected_review');
    const reviewed=c.action==='stage'?null:review(proof);
    const digest=sha(['memory-review-receipt-v2',s,c,reviewed]);
    const initial=this.#db.read(()=>{
      const prior=this.#receipt(s,c,digest);
      return prior?{prior}:{old:this.#basis(s,c)};
    });
    if(initial.prior)return initial.prior;
    const observed=c.action==='archive'?null:await this.#observe(s,c.noteId,'review');
    return this.#db.write(()=>{
      const replay=this.#receipt(s,c,digest);
      if(replay)return replay;
      const old=this.#basis(s,c);
      if(!same(initial.old,old))throw new Error('stale_review_revision');
      if(observed)this.#matchSource(s,c.noteId,'review',observed);
      const target=this.#planned(s,c,old,observed);
      const key=this.#key(s),note=target.revision,ref=note.reference;
      if(reviewed){
        if(reviewed.digest!==target.reviewDigest)throw new Error('preview_changed');
        if(this.#db.get('SELECT 1 FROM receipt WHERE workspace=? AND agent=? AND owner=? AND approval=?',...key,reviewed.id))
          throw new Error('review_used');
        if(this.#broker.confirms(s,c.noteId,reviewed.id,target.reviewDigest)!==true)throw new Error('review_required');
      }
      if(observed)this.#matchSource(s,c.noteId,'review',observed);
      this.#permit(s,'review',c.noteId);
      this.#db.run('INSERT INTO note_revision VALUES (?,?,?,?,?,?,?,?,?,?)',...key,c.noteId,note.revision,note.status,
        ref.sourceId,ref.generation,ref.contentSha256,ref.bytes);
      this.#db.run(`INSERT INTO note_head VALUES (?,?,?,?,?)
        ON CONFLICT(workspace,agent,owner,note) DO UPDATE SET v=excluded.v`,...key,c.noteId,note.revision);
      this.#db.run('INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?,?)',...key,c.noteId,c.key,digest,
        note.revision,note.status,reviewed?.id??null);
      return Object.freeze({revision:note.revision,status:note.status,replay:false});
    });
  }

  inspect(rawScope:Scope,noteId:string):Revision|null{
    const s=scope(rawScope);id(noteId);
    return this.#db.read(()=>{
      this.#permit(s,'inspect',noteId);
      return this.#find(s,noteId);
    });
  }

  #settings(s:Scope):Settings{
    const r=this.#db.get('SELECT v,recall,maintenance,tools,logging FROM controls WHERE workspace=? AND agent=? AND owner=?',...this.#key(s));
    return r?Object.freeze({revision:numeric(r.v,1),controls:Object.freeze({
      recall:bit(r.recall),maintenance:bit(r.maintenance),tools:bit(r.tools),logging:bit(r.logging),
    })}):Object.freeze({revision:0,controls:defaults});
  }

  getControls(rawScope:Scope):Settings{
    const s=scope(rawScope);
    return this.#db.read(()=>{this.#permit(s,'controls',null);return this.#settings(s);});
  }

  setControls(rawScope:Scope,expected:number,flags:unknown):Settings{
    const s=scope(rawScope), controlled=controls(flags);numeric(expected,0);
    return this.#db.write(()=>{
      this.#permit(s,'controls',null);
      const old=this.#settings(s);
      if(old.revision!==expected)throw new Error('stale_control_revision');
      const next=numeric(expected+1,1);
      this.#db.run(`INSERT INTO controls VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(workspace,agent,owner) DO UPDATE
        SET v=excluded.v,recall=excluded.recall,maintenance=excluded.maintenance,tools=excluded.tools,logging=excluded.logging`,
        ...this.#key(s),next,Number(controlled.recall),Number(controlled.maintenance),Number(controlled.tools),Number(controlled.logging));
      return Object.freeze({revision:next,controls:controlled});
    });
  }

  #recallBasis(s:Scope,noteId:string):{note:Revision;settingsVersion:number}|null{
    if(!this.#allowed(s,'recall',noteId))return null;
    const setting=this.#settings(s);
    if(!setting.controls.recall)return null;
    const note=this.#find(s,noteId);
    if(!note || note.status!=='reviewed' && note.status!=='corrected')return null;
    return {note,settingsVersion:setting.revision};
  }

  async recall(rawScope:Scope,noteId:string):Promise<Revision|null>{
    const s=scope(rawScope);id(noteId);
    const prior=this.#db.read(()=>this.#recallBasis(s,noteId));
    if(!prior)return null;
    let observed:Evidence;
    try{observed=await this.#observe(s,noteId,'recall');}catch{return null;}
    return this.#db.read(()=>{
      const current=this.#recallBasis(s,noteId);
      if(!current || !same(prior,current) || !same(current.note.reference,observed))return null;
      try{this.#matchSource(s,noteId,'recall',observed);}catch{return null;}
      return current.note;
    });
  }
}
