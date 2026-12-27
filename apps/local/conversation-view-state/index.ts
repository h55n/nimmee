import { createHash } from 'node:crypto';
import { StateDatabase } from './store.ts';
import { command, id, outcome, scoped, visible, type View, type Command, type Operation,
  type Outcome, type Preferences, type Scope } from './spec.ts';

export type Broker = Readonly<{
  visible(scope:Scope,conversationId:string,operation:Operation):View|null;
  recordable(scope:Scope,view:View,position:string):boolean;
}>;
export type Snapshot = Readonly<{
  conversationId:string;
  epoch:string;
  visibilityRevision:string;
  preferences:Preferences;
  preferencesRevision:string;
  readThrough:string;
  manualUnread:boolean;
  manualRevision:string;
  hasUnread:boolean;
}>;
export type Result = Readonly<{outcome:Outcome;replay:boolean}>;
type Marker = Readonly<{through:bigint;revision:bigint;unread:boolean}>;

const defaults=Object.freeze({pinned:false,muted:false,hidden:false,archived:false});
const max=999999999999999999n;

function integer(raw:unknown):bigint{
  if(typeof raw!=='bigint' || raw<0n || raw>max)throw new Error('invalid_saved_integer');
  return raw;
}

function flag(raw:unknown):boolean{
  if(raw===1n)return true;
  if(raw===0n)return false;
  throw new Error('invalid_saved_flag');
}

function next(current:bigint):bigint{return integer(current+1n);}

function saved(raw:unknown):Outcome{
  if(typeof raw!=='string')throw new Error('invalid_saved_outcome');
  return outcome(JSON.parse(raw));
}

function signature(req:Command):string{
  return createHash('sha256').update(JSON.stringify(['view-command-v1',req])).digest('hex');
}

export class ConversationViewState{
  readonly #db:StateDatabase;
  readonly #broker:Broker;

  constructor(path:string,broker:Broker){
    if(!broker || typeof broker.visible!=='function' || typeof broker.recordable!=='function')
      throw new TypeError('invalid_trusted_host');
    this.#broker=broker;
    this.#db=new StateDatabase(path);
  }

  close():void{this.#db.close();}

  #view(scope:Scope,conversationId:string,op:Operation):View{
    return visible(this.#broker.visible(scope,conversationId,op),scope,conversationId);
  }

  #key(v:View){
    return [v.workspaceId,v.viewerId,v.conversationId] as const;
  }
  #partition(v:View){
    return [...this.#key(v),BigInt(v.epoch),BigInt(v.visibilityRevision)] as const;
  }

  #fence(view:View,save:boolean):void{
    const key=this.#key(view),epoch=BigInt(view.epoch),visibility=BigInt(view.visibilityRevision);
    const old=this.#db.get('SELECT epoch,visibility FROM view_fence WHERE workspace=? AND viewer=? AND conversation=?',...key);
    if(old){
      const olderEpoch=integer(old.epoch),olderVisibility=integer(old.visibility);
      if(epoch<olderEpoch || (epoch===olderEpoch && visibility<olderVisibility))throw new Error('stale_view');
      if(!save || (epoch===olderEpoch && visibility===olderVisibility))return;
    }
    if(save)this.#db.run(`INSERT INTO view_fence VALUES (?,?,?,?,?)
      ON CONFLICT(workspace,viewer,conversation) DO UPDATE SET epoch=excluded.epoch,visibility=excluded.visibility`,
      ...key,epoch,visibility);
  }

  #preferences(view:View):{current:Preferences;revision:bigint}{
    const row=this.#db.get('SELECT v,pinned,muted,hidden,archived FROM viewer_pref WHERE workspace=? AND viewer=? AND conversation=?',
      ...this.#key(view));
    if(!row)return {current:defaults,revision:0n};
    return {revision:integer(row.v),current:Object.freeze({
      pinned:flag(row.pinned),muted:flag(row.muted),hidden:flag(row.hidden),archived:flag(row.archived),
    })};
  }

  #marker(view:View):Marker{
    const row=this.#db.get(`SELECT through_no,manual_version,manual_unread FROM marker
      WHERE workspace=? AND viewer=? AND conversation=? AND epoch=? AND visibility=?`,...this.#partition(view));
    const marker=row?{through:integer(row.through_no),revision:integer(row.manual_version),unread:flag(row.manual_unread)}
      :{through:0n,revision:0n,unread:false};
    if(marker.through>BigInt(view.highestVisible))throw new Error('inconsistent_visibility');
    return marker;
  }

  get(ownerScope:Scope,conversationId:string):Snapshot{
    id(conversationId);
    const owner=scoped(ownerScope);
    return this.#db.read(()=>{
      const view=this.#view(owner,conversationId,'inspect');
      this.#fence(view,false);
      const prefs=this.#preferences(view),marker=this.#marker(view);
      return Object.freeze({conversationId,epoch:view.epoch,visibilityRevision:view.visibilityRevision,
        preferences:prefs.current,preferencesRevision:prefs.revision.toString(),readThrough:marker.through.toString(),
        manualUnread:marker.unread,manualRevision:marker.revision.toString(),
        hasUnread:marker.unread || marker.through<BigInt(view.highestVisible)});
    });
  }

  #storeMarker(view:View,through:bigint,revision:bigint,unread:boolean):void{
    this.#db.run(`INSERT INTO marker VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(workspace,viewer,conversation,epoch,visibility) DO UPDATE SET
      through_no=excluded.through_no,manual_version=excluded.manual_version,manual_unread=excluded.manual_unread`,
      ...this.#partition(view),through,revision,Number(unread));
  }

  #apply(s:Scope,view:View,req:Command,marker:Marker):Outcome{
    if(req.kind==='preferences'){
      const prefs=this.#preferences(view);
      if(prefs.revision!==BigInt(req.expected))throw new Error('stale_revision');
      const v=next(prefs.revision), updated={...prefs.current,...req.patch};
      this.#db.run(`INSERT INTO viewer_pref VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(workspace,viewer,conversation) DO UPDATE SET v=excluded.v,
          pinned=excluded.pinned,muted=excluded.muted,hidden=excluded.hidden,archived=excluded.archived`,
        ...this.#key(view),v,Number(updated.pinned),Number(updated.muted),Number(updated.hidden),Number(updated.archived));
      return Object.freeze({kind:'preferences',revision:v.toString()});
    }
    const {through,revision}=marker;
    if(req.kind==='manual-unread'){
      if(revision!==BigInt(req.expected))throw new Error('stale_revision');
      const v=next(revision);
      this.#storeMarker(view,through,v,req.unread);
      return Object.freeze({kind:'manual-unread',revision:v.toString(),unread:req.unread});
    }
    const requested=BigInt(req.through);
    if(requested>BigInt(view.highestVisible) || this.#broker.recordable(s,view,req.through)!==true)
      throw new Error('position_not_visible');
    const current=requested>through?requested:through;
    this.#storeMarker(view,current,revision,marker.unread);
    return Object.freeze({kind:'read',through:current.toString()});
  }

  execute(ownerScope:Scope,input:unknown):Result{
    const req=command(input),owner=scoped(ownerScope);
    return this.#db.write(()=>{
      const view=this.#view(owner,req.conversationId,req.kind);
      if(req.epoch!==view.epoch || req.visibilityRevision!==view.visibilityRevision)throw new Error('stale_view');
      this.#fence(view,true);
      const marker=this.#marker(view);
      const receiptKey=[...this.#partition(view),req.kind,req.key] as const,digest=signature(req);
      const previous=this.#db.get(`SELECT digest,outcome FROM receipt WHERE workspace=? AND viewer=? AND conversation=?
        AND epoch=? AND visibility=? AND kind=? AND key=?`,...receiptKey);
      if(previous){
        if(previous.digest!==digest)throw new Error('key_reused');
        return Object.freeze({outcome:saved(previous.outcome),replay:true});
      }
      const result=this.#apply(owner,view,req,marker);
      this.#db.run('INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?,?)',...receiptKey,digest,JSON.stringify(result));
      return Object.freeze({outcome:result,replay:false});
    });
  }
}
