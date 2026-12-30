import {join,basename,dirname,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {lstatSync,realpathSync} from 'node:fs';
import {LocalJournal,type RunView,type PendingApprovalScope,type PendingApprovalProjection,type PendingApprovalRow,type HistoryCursor,type JournalHistoryPage} from '../src/journal.ts';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {createFixtureDirectory,DirectoryUnavailable,type FixtureDirectoryOptions} from './directory.ts';
import {historyPageLimit,beginHistory,assertHistoryFresh,historyCursorFor,issueHistoryPage,exactHistoryRow,validPageId,HistoryWindowError,type HistoryWindow,type FixtureHistoryPage} from './workspace-projection.ts';
export type {FixtureHistoryPage} from './workspace-projection.ts';
import {FakeNoteProvider} from '../src/fake-provider.ts';
import {JournalError} from '../src/database.ts';
import {id,ordinal,instant} from '../../../packages/contracts/v1/codec.ts';
import {parseCommandBytes,parseVersioned,v1,type Effect,type Event} from '../../../packages/contracts/v1/wire.ts';
import {intentDigest} from '../../../packages/contracts/v1/policy.ts';
import type {Scope} from '../../../packages/ui/composer/model.ts';

export type Tenant='a'|'b';
export type FixtureContext=Readonly<{scope:Scope;agent:string;binding?:string}>;
export type FixtureRun=Readonly<{runId:string;state:RunView['state'];version:string}>;
export type FixtureSnapshot=FixtureRun&Readonly<{effect:'none'|'dispatching'|'applied';receipt?:string;approval?:Readonly<{id:string;expiresAt:string;effect:Effect}>}>;
export type FixturePending=Readonly<{
  scope:Readonly<{viewerId:string;workspaceId:string;authorizationRevision:number;challenge:string}>;
  revision:number;observedAt:string;complete:true;
  items:readonly Readonly<{threadId:string;threadLabel:string;itemId:string;itemVersion:number;kind:'approval';
    agentLabel:string;location:'device';requestedAt:string;expiresAt:string}>[];
}>;
export type FixtureEvidence=Readonly<{providerCount:number;queued:readonly Event[]}>;
export class FixtureError extends Error{
  constructor(readonlyCode:string,readonlyStatus:number){super(readonlyCode);this.code=readonlyCode;this.status=readonlyStatus;}
  readonly code:string;readonly status:number;
}
const refused=(code='unavailable',status=503):never=>{throw new FixtureError(code,status);};
export function privateFixtureDirectory(directory:string):void{
  const stat=lstatSync(directory);
  if(!isAbsolute(directory)||realpathSync(directory)!==directory||dirname(directory)!==realpathSync(tmpdir())||
    !/^nimmee-web-journal-[A-Za-z0-9]{6}$/.test(basename(directory))||!stat.isDirectory()||
    (process.platform!=='win32'&&((stat.mode&0o077)!==0||stat.uid!==process.getuid?.())))refused();
}
const validToken=(s:unknown):s is string=>typeof s==='string'&&s.length===64&&!/[^0-9a-f]/.test(s);
export function fixtureTokens(tokens:unknown):tokens is readonly [string,string]{
  return Array.isArray(tokens)&&tokens.length===2&&validToken(tokens[0])&&validToken(tokens[1])&&tokens[0]!==tokens[1];
}
const displayFreshness=30_000;
function safeRevision(raw:unknown,positive=false):number{
  if(typeof raw!=='string'||!/^[0-9]{1,16}$/.test(raw)||!Number.isSafeInteger(Number(raw))||
    String(Number(raw))!==raw||(positive&&Number(raw)<=0))return refused('invalid_input',422);
  return Number(raw);
}
function checkedChallenge(raw:unknown):string{
  if(typeof raw!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}:[1-9][0-9]{0,15}$/).test(raw))
    return refused('invalid_input',422);
  safeRevision(raw.slice(raw.indexOf(':')+1),true);return raw;
}
function nowUtc():number{
  const now=Date.now();if(!Number.isSafeInteger(now)||Object.is(now,-0)||now<0||now>253402300799999)return refused();
  return now;
}
const states=new Set(['queued','running','waiting','cancelled','succeeded','failed']);
function result(run:RunView):FixtureRun{
  if(!states.has(run.state))return refused();return Object.freeze({runId:id.read(run.id),state:run.state,version:ordinal.read(run.version)});
}
export function createFixtureHost(directory:string,tokens:readonly [string,string],options:FixtureDirectoryOptions={}){
  privateFixtureDirectory(directory);if(!fixtureTokens(tokens))return refused();
  let crashTenant:Tenant|null=null;
  type IssuedPending=Readonly<{challenge:string;projection:PendingApprovalProjection;issuedMono:number}>;
  type Session={binding?:string;scope:Scope;agent:string;journal:LocalJournal;provider:FakeNoteProvider;directory:ReturnType<typeof createFixtureDirectory>;
    pending?:IssuedPending;history?:HistoryWindow;lastProjectionAt?:string};
  const tenants=new Map<Tenant,Session>(),sessions=new Map<string,Session>();
  const close=()=>{for(const s of tenants.values()){s.directory.revoke();try{s.journal.close();}finally{s.provider.close();}}tenants.clear();sessions.clear();};
  try{
    for(const [index,tenant] of (['a','b'] as const).entries()){
      const scope=Object.freeze({viewer:`fixture-owner-${tenant}`,workspace:`fixture-workspace-${tenant}`,thread:`fixture-room-${tenant}`,revision:'1'});
      const agent=`fixture-agent-${tenant}`;
      const roomDirectory=createFixtureDirectory({thread:scope.thread,agent,label:options.rooms?.[tenant]?.some(r=>r.writable===true)?'Home room':'Current room'},options.rooms?.[tenant],options.monotonicNow);
      const provider=new FakeNoteProvider(join(directory,`provider-${tenant}.sqlite`));
      try{
        const journal=new LocalJournal(join(directory,`journal-${tenant}.sqlite`),scope.workspace,scope.viewer,{fault(point){if(point==='after_provider_commit'&&crashTenant===tenant)process.exit(87);}});
        const session:Session={scope,agent,journal,provider,directory:roomDirectory,...(roomDirectory.switching?{binding:randomUUID()}:{})};tenants.set(tenant,session);sessions.set(tokens[index],session);
      }catch(error){provider.close();throw error;}
    }
  }catch(error){close();throw error;}
  function session(token:unknown):Session{const s=validToken(token)?sessions.get(token):undefined;return s??refused('unauthorized',401);}
  function trusted(tenant:Tenant):Session{return tenants.get(tenant)??refused('not_found',404);}
  function nativeScope(s:Session):PendingApprovalScope{
    return {workspace:s.scope.workspace,owner:s.scope.viewer,thread:s.scope.thread,agent:s.agent};
  }
  function projection(s:Session):PendingApprovalProjection{
    const value=s.journal.pendingApprovalProjection(nativeScope(s));
    if(s.lastProjectionAt!==undefined&&value.observedAt<s.lastProjectionAt)return refused();
    s.lastProjectionAt=value.observedAt;
    return value;
  }
  function historyProjection(s:Session,cursor:HistoryCursor|null):JournalHistoryPage{
    const value=s.journal.runHistoryProjection(nativeScope(s),cursor,historyPageLimit);
    if(s.lastProjectionAt!==undefined&&value.observedAt<s.lastProjectionAt)return refused();
    s.lastProjectionAt=value.observedAt;
    return value;
  }
  function activeHistory(s:Session,rawChallenge:unknown):HistoryWindow{
    const challenge=checkedChallenge(rawChallenge),window=s.history;
    if(!window||window.scope.challenge!==challenge)return refused('version_conflict',412);
    return window;
  }
  function checkedHistory(s:Session,window:HistoryWindow){
    if(s.history!==window||window.scope.viewerId!==s.scope.viewer||window.scope.workspaceId!==s.scope.workspace||
      window.scope.threadId!==s.scope.thread||window.scope.agentId!==s.agent||
      window.scope.authorizationRevision!==safeRevision(s.scope.revision,true))return refused('version_conflict',412);
    assertHistoryFresh(window,nowUtc(),performance.now());
  }
  function retireHistory(s:Session,window:HistoryWindow,error:unknown):never{
    if(s.history===window)s.history=undefined;
    if(error instanceof HistoryWindowError)return refused('version_conflict',412);
    throw error;
  }
  function pendingDto(s:Session,issued:IssuedPending):FixturePending{
    const {projection:p,challenge}=issued;
    const items=p.rows.map(row=>Object.freeze({threadId:row.thread,threadLabel:row.thread,itemId:row.approvalId,
      itemVersion:safeRevision(row.version,true),kind:'approval' as const,agentLabel:row.agent,location:'device' as const,
      requestedAt:row.requestedAt,expiresAt:row.expiresAt}));
    return Object.freeze({scope:Object.freeze({viewerId:s.scope.viewer,workspaceId:s.scope.workspace,
      authorizationRevision:safeRevision(s.scope.revision,true),challenge}),revision:safeRevision(p.revision),
      observedAt:p.observedAt,complete:true,items:Object.freeze(items)});
  }
  function matchingReview(s:Session,issued:IssuedPending,approvalId:string,version:string):PendingApprovalRow{
    if(s.pending!==issued)return refused('version_conflict',412);
    let current:PendingApprovalProjection;
    try{
      current=projection(s);const prior=issued.projection,mono=performance.now();
      if(!Number.isFinite(mono)||mono<issued.issuedMono||mono-issued.issuedMono>=displayFreshness||
        Date.parse(current.observedAt)-Date.parse(prior.observedAt)>=displayFreshness||
        current.revision!==prior.revision||JSON.stringify(current.rows)!==JSON.stringify(prior.rows))
        return refused('version_conflict',412);
    }catch(error){if(s.pending===issued)s.pending=undefined;throw error;}
    const row=current.rows.find(item=>item.approvalId===approvalId&&item.version===version);
    return row??refused('version_conflict',412);
  }
  async function selected(s:Session,runId:string):Promise<FixtureSnapshot>{
    s.journal.assertRunScope(nativeScope(s),runId);
    const view=s.journal.get(id.read(runId)),base=result(view);
    if(view.effect!=='none'&&view.effect!=='dispatching'&&view.effect!=='applied')return refused();
    const receipt=view.receipt===undefined?undefined:id.read(view.receipt);
    if(view.state==='waiting'&&view.approval?.status==='pending'){
      const approvalId=id.read(view.approval.id),expiresAt=instant.read(view.approval.expiresAt);
      if(Date.parse(expiresAt)<=nowUtc())return Object.freeze({...base,effect:view.effect});
      const effect=parseVersioned(v1.effect,s.journal.effectPreview(runId));
      if(effect.workspaceId!==s.scope.workspace||effect.runId!==runId||effect.intent.destination!==s.scope.thread||effect.intentDigest!==view.approval.digest||await intentDigest(effect.intent)!==effect.intentDigest)return refused();
      s.journal.assertRunScope(nativeScope(s),runId);
      const current=s.journal.get(runId);
      if(current.version!==view.version||current.state!==view.state||current.approval?.id!==approvalId||current.approval?.digest!==effect.intentDigest||
        current.approval?.expiresAt!==expiresAt||current.approval?.status!=='pending'||Date.parse(expiresAt)<=nowUtc())return refused('version_conflict',412);
      return Object.freeze({...base,effect:view.effect,approval:Object.freeze({id:approvalId,expiresAt,effect})});
    }
    return Object.freeze({...base,effect:view.effect,...(receipt===undefined?{}:{receipt})});
  }
  return {
    context(token:unknown):FixtureContext{const s=session(token);return Object.freeze({scope:s.scope,agent:s.agent,...(s.binding?{binding:s.binding}:{})});},
    checkBinding(token:unknown,binding:string|undefined,requireWindow=false){
      const s=session(token);
      if(binding!==s.binding)return refused('version_conflict',412);
      if(requireWindow&&s.binding)s.directory.validate(s.scope.revision);
    },
    activate(token:unknown,binding:string|undefined,handle:string){
      const s=session(token);
      if(!binding||binding!==s.binding)return refused('version_conflict',412);
      const revision=safeRevision(s.scope.revision,true)+1;
      if(!Number.isSafeInteger(revision))return refused();
      const next=randomUUID(),room=s.directory.activate(s.scope.revision,handle);
      s.scope=Object.freeze({...s.scope,thread:room.thread,revision:String(revision)});
      s.agent=room.agent;s.binding=next;s.pending=undefined;s.history=undefined;
      return {revision:s.scope.revision,binding:next};
    },
    authorized(token:unknown):void{session(token);},
    directory(token:unknown){
      const s=session(token);return s.directory.list(()=>session(token)===s?s.scope.revision:undefined);
    },
    directoryMessages(token:unknown,handle:unknown,continuation:unknown=null){
      const s=session(token);return s.directory.page(()=>session(token)===s?s.scope.revision:undefined,
        {owner:s.scope.viewer,workspace:s.scope.workspace},handle,continuation,(scope,cursor)=>s.journal.directoryMessagePage(scope,cursor));
    },
    revokeDirectory(tenant:Tenant):void{trusted(tenant).directory.revoke();},
    append(token:unknown,key:string,bytes:Uint8Array):FixtureRun{
      const s=session(token),body=parseCommandBytes(1,'append',bytes);id.read(key);
      if(body.parts.length!==1||body.mentions.length!==1||body.mentions[0]!==s.agent)return refused('invalid_input',422);
      s.pending=undefined;return result(s.journal.create(s.scope.thread,key,body));
    },
    read(token:unknown,runId:string):Promise<FixtureSnapshot>{return selected(session(token),runId);},
    pending(token:unknown,rawChallenge:unknown):FixturePending{
      const s=session(token);s.pending=undefined;
      const challenge=checkedChallenge(rawChallenge),issuedMono=performance.now(),p=projection(s);
      if(!Number.isFinite(issuedMono))return refused();
      const issued=Object.freeze({challenge,projection:p,issuedMono});
      const dto=pendingDto(s,issued);s.pending=issued;return dto;
    },
    async review(token:unknown,rawChallenge:unknown,revision:string,approvalId:string,version:string):Promise<FixtureSnapshot>{
      const s=session(token),challenge=checkedChallenge(rawChallenge),issued=s.pending;
      safeRevision(revision);safeRevision(version,true);id.read(approvalId);
      if(!issued||issued.challenge!==challenge||issued.projection.revision!==revision)return refused('version_conflict',412);
      const row=matchingReview(s,issued,approvalId,version);let view:FixtureSnapshot;
      try{view=await selected(s,row.runId);}catch(error){if(s.pending===issued)s.pending=undefined;throw error;}
      if(session(token)!==s||s.pending!==issued)return refused('version_conflict',412);
      const current=matchingReview(s,issued,approvalId,version);
      if(current.runId!==row.runId||current.digest!==row.digest||view.runId!==row.runId||view.version!==version||
        view.state!=='waiting'||view.approval?.id!==approvalId||view.approval.expiresAt!==current.expiresAt||
        view.approval.effect.intentDigest!==current.digest){
        if(s.pending===issued)s.pending=undefined;return refused('version_conflict',412);
      }
      return view;
    },
    history(token:unknown,rawChallenge:unknown):FixtureHistoryPage{
      const s=session(token);s.history=undefined;
      const challenge=checkedChallenge(rawChallenge),issuedMono=performance.now(),p=historyProjection(s,null);
      try{
        const window=beginHistory({viewerId:s.scope.viewer,workspaceId:s.scope.workspace,threadId:s.scope.thread,
          agentId:s.agent,authorizationRevision:safeRevision(s.scope.revision,true),challenge},p,issuedMono);
        assertHistoryFresh(window,nowUtc(),performance.now());
        const result=issueHistoryPage(window,window.currentPageId,p);s.history=window;return result;
      }catch(error){if(error instanceof HistoryWindowError)return refused('version_conflict',412);throw error;}
    },
    historyPage(token:unknown,rawChallenge:unknown,pageId:unknown):FixtureHistoryPage{
      const s=session(token),window=activeHistory(s,rawChallenge);
      if(!validPageId(pageId))return refused('invalid_input',422);
      try{
        checkedHistory(s,window);const cursor=historyCursorFor(window,pageId,true),p=historyProjection(s,cursor);
        checkedHistory(s,window);return issueHistoryPage(window,pageId,p);
      }catch(error){return retireHistory(s,window,error);}
    },
    async historyDetail(token:unknown,rawChallenge:unknown,pageId:unknown,runId:string,version:string):Promise<FixtureSnapshot>{
      const s=session(token),window=activeHistory(s,rawChallenge);
      if(!validPageId(pageId))return refused('invalid_input',422);
      id.read(runId);safeRevision(version,true);
      try{
        checkedHistory(s,window);const cursor=historyCursorFor(window,pageId,false);
        const row=exactHistoryRow(window,pageId,historyProjection(s,cursor),runId,version),view=await selected(s,row.runId);
        if(session(token)!==s)return refused('version_conflict',412);
        checkedHistory(s,window);historyCursorFor(window,pageId,false);
        const current=exactHistoryRow(window,pageId,historyProjection(s,cursor),runId,version);
        checkedHistory(s,window);
        if(current.runId!==row.runId||current.version!==row.version||current.createdSeq!==row.createdSeq||
          current.state!==row.state||view.runId!==row.runId||view.version!==row.version||view.state!==row.state)
          return refused('version_conflict',412);
        return view;
      }catch(error){return retireHistory(s,window,error);}
    },
    decide(token:unknown,runId:string,approvalId:string,key:string,version:string,bytes:Uint8Array):FixtureRun{
      const s=session(token),body=parseCommandBytes(1,'decision',bytes);
      s.journal.assertRunScope(nativeScope(s),id.read(runId));s.pending=undefined;s.history=undefined;
      return result(s.journal.decideCommand(id.read(runId),id.read(key),ordinal.read(version),id.read(approvalId),body));
    },
    advance(tenant:Tenant,runId:string,crash=false):FixtureRun{
      const s=trusted(tenant);crashTenant=crash?tenant:null;
      try{return result(s.journal.advance(id.read(runId),s.provider));}finally{crashTenant=null;}
    },
    evidence(tenant:Tenant,runId:string):FixtureEvidence{
      const s=trusted(tenant),selectedId=id.read(runId),before=s.journal.get(selectedId);
      const queued:Event[]=[],seen=new Set<string>(),pageSize=256,pageLimit=4;
      let cursor='0',complete=false;
      for(let pageNo=0;pageNo<pageLimit;pageNo++){
        const page=s.journal.events(cursor,pageSize);
        if(page.length>pageSize)return refused();
        for(const row of page){
          const seq=ordinal.read(row.seq),numeric=Number(seq);
          if(!Number.isSafeInteger(numeric)||numeric<=Number(cursor))return refused();
          cursor=seq;
          if(row.type!=='run.queued'||row.aggregate.id!==selectedId)continue;
          const event=parseVersioned(v1.event,row);
          if(event.workspaceId!==s.scope.workspace||event.data.conversationId!==s.scope.thread||
            event.data.agentId!==s.agent||event.data.taskId!==selectedId||event.traceId!==selectedId||seen.has(event.id))return refused();
          seen.add(event.id);queued.push(event);
        }
        if(page.length<pageSize){complete=true;break;}
      }
      if(!complete&&s.journal.events(cursor,1).length!==0)return refused();
      if(!queued.length)return refused();
      const providerCount=s.provider.countNotes();
      if(JSON.stringify(s.journal.get(selectedId))!==JSON.stringify(before))return refused();
      return Object.freeze({providerCount,queued:Object.freeze(queued)});
    },close,
  };
}
export type FixtureHost=ReturnType<typeof createFixtureHost>;
export const errorResult=(error:unknown):Readonly<{status:number;code:string}>=>{
  if(error instanceof DirectoryUnavailable)return {status:404,code:'not_found'};
  if(error instanceof FixtureError)return {status:error.status,code:error.code};
  if(error instanceof JournalError){
    const code=error.code;
    if(code==='not_found')return {status:404,code};if(code==='version_conflict')return {status:412,code};
    if(['key_reused','message_reused','intent_mismatch','approval_expired','preview_unavailable'].includes(code))return {status:409,code};
    if(['invalid_id','invalid_fields','invalid_integer','invalid_decision','invalid_text','unsupported_fixture_shape'].includes(code))return {status:422,code:'invalid_input'};
  }
  return {status:503,code:'unavailable'};
};
