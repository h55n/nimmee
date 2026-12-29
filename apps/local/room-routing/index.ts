import { createHash } from 'node:crypto';
import { capture,choose,command,id,integer,scope,type Capture,type Decision,type Envelope,type Scope } from './policy.ts';
import { RoutingDatabase } from './store.ts';

export type Broker=Readonly<{
  accepted(scope:Scope,roomId:string,messageId:string,operation:'plan'|'inspect'):Envelope|null;
}>;
export type Snapshot=Readonly<
  {kind:'missing'} |
  {kind:'stale';revision:number} |
  {kind:'current';revision:number;decision:Decision}
>;
export type Result=Readonly<{revision:number;decision:Decision;continuation:'created'|'reused'|'replayed'}>;

type Saved={revision:number;evidence:string;decision:string};
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

function version(raw:unknown):number{
  if(typeof raw!=='bigint' || raw<1n || raw>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('invalid_saved_version');
  return Number(raw);
}

function text(raw:unknown):string{
  if(typeof raw!=='string')throw new Error('invalid_saved_record');
  return raw;
}

export class RoomRouting{
  readonly #db:RoutingDatabase;
  readonly #broker:Broker;

  constructor(path:string,broker:Broker){
    if(!broker || typeof broker.accepted!=='function')throw new TypeError('invalid_trusted_host');
    this.#broker=broker;
    this.#db=new RoutingDatabase(path);
  }

  close():void{this.#db.close();}

  #captured(s:Scope,roomId:string,messageId:string,action:'plan'|'inspect'):Capture{
    return capture(this.#broker.accepted(s,roomId,messageId,action),s,roomId,messageId);
  }

  #key(a:Capture){return [a.workspaceId,a.roomId,a.messageId] as const;}

  #saved(a:Capture):Saved|null{
    const row=this.#db.get(`SELECT v.v,v.evidence,v.requester,v.policy,v.membership,v.envelope,v.routing,v.decision
      FROM route_head h JOIN route_version v ON v.workspace=h.workspace AND v.room=h.room AND v.message=h.message AND v.v=h.v
      WHERE h.workspace=? AND h.room=? AND h.message=?`,...this.#key(a));
    if(!row)return null;
    if(row.requester!==a.requesterId)throw new Error('message_not_found');
    for(const [previous,current] of [[row.policy,a.policyRevision],[row.membership,a.membershipRevision],
      [row.envelope,a.messageRevision],[row.routing,a.routingRevision]] as const){
      if(typeof previous!=='bigint' || previous<0n || previous>BigInt(current))throw new Error('stale_source_revision');
    }
    return {revision:version(row.v),evidence:text(row.evidence),decision:text(row.decision)};
  }

  #match(a:Capture,stored:Saved):Decision{
    const decided=choose(a);
    if(stored.decision!==JSON.stringify(decided))throw new Error('invalid_saved_decision');
    return decided;
  }

  inspect(rawScope:Scope,roomId:string,messageId:string):Snapshot{
    id(roomId);id(messageId);
    const s=scope(rawScope);
    return this.#db.read(()=>{
      const a=this.#captured(s,roomId,messageId,'inspect'),stored=this.#saved(a);
      if(!stored)return Object.freeze({kind:'missing'});
      if(stored.evidence!==sha(a))return Object.freeze({kind:'stale',revision:stored.revision});
      return Object.freeze({kind:'current',revision:stored.revision,decision:this.#match(a,stored)});
    });
  }

  plan(rawScope:Scope,input:unknown):Result{
    const s=scope(rawScope),req=command(input);
    return this.#db.write(()=>{
      const a=this.#captured(s,req.roomId,req.messageId,'plan');
      const stored=this.#saved(a),evidence=sha(a),digest=sha(req),key=[...this.#key(a),s.actorId,req.key] as const;
      const receipt=this.#db.get('SELECT digest,v FROM receipt WHERE workspace=? AND room=? AND message=? AND actor=? AND key=?',...key);
      if(receipt){
        if(receipt.digest!==digest)throw new Error('key_reused');
        if(!stored || stored.evidence!==evidence || stored.revision!==version(receipt.v))throw new Error('stale_route');
        return Object.freeze({revision:stored.revision,decision:this.#match(a,stored),continuation:'replayed'});
      }
      if((stored?.revision??null)!==req.expectedRevision)throw new Error('stale_route_revision');
      if(stored && stored.evidence===evidence){
        const decision=this.#match(a,stored);
        this.#db.run('INSERT INTO receipt VALUES (?,?,?,?,?,?,?)',...key,digest,stored.revision);
        return Object.freeze({revision:stored.revision,decision,continuation:'reused'});
      }
      const decision=choose(a),revision=integer((stored?.revision??0)+1,1);
      this.#db.run('INSERT INTO route_version VALUES (?,?,?,?,?,?,?,?,?,?,?)',...this.#key(a),revision,evidence,
        a.requesterId,BigInt(a.policyRevision),BigInt(a.membershipRevision),BigInt(a.messageRevision),BigInt(a.routingRevision),
        JSON.stringify(decision));
      this.#db.run(`INSERT INTO route_head VALUES (?,?,?,?)
        ON CONFLICT(workspace,room,message) DO UPDATE SET v=excluded.v`,...this.#key(a),revision);
      this.#db.run('INSERT INTO receipt VALUES (?,?,?,?,?,?,?)',...key,digest,revision);
      return Object.freeze({revision,decision,continuation:'created'});
    });
  }
}
