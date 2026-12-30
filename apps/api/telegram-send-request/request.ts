import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {id as ledgerIdCodec} from '../../../packages/contracts/v1/codec.ts';

const identityFields=['workspace','agent','run','actionSlot','request','effect','installation','account','route','requester'] as const;
const revisionFields=['epoch','routeRevision','grantRevision','policyRevision','authorityRevision'] as const;
const scopeFields=[...identityFields,...revisionFields,'provider','chatType','chatId','topicMode','topicId'] as const;
type Scope=Readonly<Record<typeof identityFields[number]|typeof revisionFields[number],string>&{
  provider:'telegram',chatType:'private'|'group'|'supergroup',chatId:string,topicMode:'none'|'forum_topic',topicId:string|null
}>;
type Route=Readonly<{scope:Scope,observedAtMs:number,expiresAtMs:number}>;
type Failure=Readonly<{kind:'unavailable',reason:'invalid'|'authority_mismatch'|'stale'}>;
type Digests=Readonly<{scope:Scope,bodyDigest:string,intentDigest:string}>;
type Description=Digests&Readonly<{kind:'described'}>;
type Prepared=Digests&Readonly<{kind:'prepared',bodyJson:string,approvalId:string,approvalRevision:string,
  approvedAtMs:number,authorityObservedAtMs:number,routeObservedAtMs:number,expiresAtMs:number}>;
type Internal=Digests&Readonly<{route:Route,bodyJson:string}>;
const operation='telegram.sendMessage.prepare';
const maxTime=253402300799999,freshness=5000,maxChat=4503599627370495n,maxTopic=2147483647n,maxText=4096,maxBody=32768;
const denied=(reason:Failure['reason']):Failure=>Object.freeze({kind:'unavailable',reason});
const hash=(v:string)=>createHash('sha256').update(v,'utf8').digest('hex');
const validDigest=(v:unknown):v is string=>typeof v==='string'&&v.length===64&&!/[^a-f0-9]/.test(v);
const id=(v:unknown):v is string=>{try{ledgerIdCodec.read(v);return true;}catch{return false;}};
const ordinal=(v:unknown):v is string=>typeof v==='string'&&v.length<=18&&/^[1-9]/.test(v)&&!/[^0-9]/.test(v);
const time=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=maxTime&&!Object.is(v,-0);
function chatId(v:unknown):v is string{
  if(typeof v!=='string'||v.length>17)return false;
  const positive=v.startsWith('-')?v.slice(1):v;
  return ordinal(positive)&&BigInt(positive)<=maxChat;
}
function topicId(v:unknown):v is string{return ordinal(v)&&BigInt(v)>=2n&&BigInt(v)<=maxTopic;}
function text(v:unknown):v is string{
  if(typeof v!=='string'||v.length===0||v.length>maxText||Buffer.byteLength(v,'utf8')>maxText||!(/\S/u.test(v))||
    /[\uD800-\uDFFF\u0000-\u0008\u000B-\u001F\u007F-\u009F\p{Cf}]/u.test(v))return false;
  return !/[@\uFF20\uFE6B]/u.test(v)&&!/(?:^|\s)[/\uFF0F][a-z]/iu.test(v)&&
    !/(?:\b[a-z][a-z0-9+.-]*:\/\/|\b(?:tg|https?|telegram):|\b(?:t\.me|telegram\.me|telegram\.dog|www\.))/iu.test(v);
}
function exact<const K extends readonly string[]>(value:unknown,fields:K):Record<K[number],unknown>|null{
  if(value===null||typeof value!=='object'||types.isProxy(value)||Array.isArray(value))return null;
  const proto=Object.getPrototypeOf(value);
  if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(value).length!==fields.length)return null;
  const out=Object.create(null) as Record<K[number],unknown>;
  for(const key of fields){const d=Object.getOwnPropertyDescriptor(value,key);
    if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return null;out[key as K[number]]=d.value;}
  return out;
}
function scopeOf(value:unknown):Scope|null{
  const fields=exact(value,scopeFields);
  if(!fields||!identityFields.every(key=>id(fields[key]))||!revisionFields.every(key=>ordinal(fields[key]))||
    fields.provider!=='telegram'||!chatId(fields.chatId)||
    (fields.chatType!=='private'&&fields.chatType!=='group'&&fields.chatType!=='supergroup')||
    (fields.chatType==='private')===fields.chatId.startsWith('-'))return null;
  if(fields.topicMode==='none'){
    if(fields.topicId!==null)return null;
  }else if(fields.topicMode!=='forum_topic'||fields.chatType!=='supergroup'||!topicId(fields.topicId))return null;
  return Object.freeze(fields as Scope);
}
function routeOf(value:unknown):Route|null{
  const fields=exact(value,['scope','observedAtMs','expiresAtMs']);
  if(!fields||!time(fields.observedAtMs)||!time(fields.expiresAtMs)||fields.observedAtMs>=fields.expiresAtMs)return null;
  const scope=scopeOf(fields.scope);
  return scope?Object.freeze({scope,observedAtMs:fields.observedAtMs,expiresAtMs:fields.expiresAtMs}):null;
}
function material(routeInput:unknown,userText:unknown,disableNotification:unknown):Internal|null{
  const route=routeOf(routeInput);
  if(!route||!text(userText)||typeof disableNotification!=='boolean')return null;
  const {scope}=route;
  const bodyJson=JSON.stringify({chat_id:Number(scope.chatId),
    ...(scope.topicId===null?{}:{message_thread_id:Number(scope.topicId)}),
    text:userText,link_preview_options:{is_disabled:true},disable_notification:disableNotification});
  if(Buffer.byteLength(bodyJson,'utf8')>maxBody)return null;
  const bodyDigest=hash(bodyJson),intentDigest=hash(JSON.stringify(['nimmee.telegram.sendMessage.request.v1',
    scopeFields.map(key=>scope[key]),bodyDigest]));
  return {route,scope,bodyJson,bodyDigest,intentDigest};
}
function matchesScope(x:Scope,y:Scope):boolean{return scopeFields.every(key=>x[key]===y[key]);}
export function describeIntent(route:unknown,userText:unknown,disableNotification:unknown):Description|Failure{
  try{
    const built=material(route,userText,disableNotification);
    return built?Object.freeze({kind:'described',scope:built.scope,bodyDigest:built.bodyDigest,intentDigest:built.intentDigest}):denied('invalid');
  }catch{return denied('invalid');}
}
export function prepareRequest(routeInput:unknown,userText:unknown,disableNotification:unknown,
  approval:unknown,authority:unknown,clock:unknown):Prepared|Failure{
  try{
    const built=material(routeInput,userText,disableNotification);
    const approved=exact(approval,['decision','approvalId','approvalRevision','approver','scope','bodyDigest','intentDigest','approvedAtMs','expiresAtMs']);
    const auth=exact(authority,['operation','approvalState','grantState','approvalId','approvalRevision','approver','scope','bodyDigest','intentDigest',
      'approvalApprovedAtMs','approvalExpiresAtMs','routeObservedAtMs','routeExpiresAtMs','grantExpiresAtMs','observedAtMs','expiresAtMs']);
    const sample=exact(clock,['previousMs','nowMs']);
    if(!built||!approved||!auth||!sample||!id(approved.approvalId)||!ordinal(approved.approvalRevision)||!id(approved.approver)||
      !validDigest(approved.bodyDigest)||!validDigest(approved.intentDigest)||!time(approved.approvedAtMs)||!time(approved.expiresAtMs)||
      approved.approvedAtMs>=approved.expiresAtMs||!id(auth.approvalId)||!ordinal(auth.approvalRevision)||!id(auth.approver)||
      !validDigest(auth.bodyDigest)||!validDigest(auth.intentDigest)||!time(auth.approvalApprovedAtMs)||!time(auth.approvalExpiresAtMs)||
      !time(auth.routeObservedAtMs)||!time(auth.routeExpiresAtMs)||!time(auth.grantExpiresAtMs)||!time(auth.observedAtMs)||
      !time(auth.expiresAtMs)||auth.observedAtMs>=auth.expiresAtMs||!time(sample.previousMs)||!time(sample.nowMs))return denied('invalid');
    const approvedScope=scopeOf(approved.scope),authScope=scopeOf(auth.scope);
    if(!approvedScope||!authScope)return denied('invalid');
    const {scope,route,bodyDigest,intentDigest}=built;
    if(approved.decision!=='approve_once'||auth.operation!==operation||auth.approvalState!=='approved_unconsumed'||auth.grantState!=='active'||
      !matchesScope(scope,approvedScope)||!matchesScope(scope,authScope)||approved.approver!==scope.requester||
      auth.approver!==approved.approver||auth.approvalId!==approved.approvalId||auth.approvalRevision!==approved.approvalRevision||
      approved.bodyDigest!==bodyDigest||auth.bodyDigest!==bodyDigest||approved.intentDigest!==intentDigest||auth.intentDigest!==intentDigest||
      auth.approvalApprovedAtMs!==approved.approvedAtMs||auth.approvalExpiresAtMs!==approved.expiresAtMs||
      auth.routeObservedAtMs!==route.observedAtMs||auth.routeExpiresAtMs!==route.expiresAtMs)return denied('authority_mismatch');
    const expiresAtMs=Math.min(maxTime,route.expiresAtMs,approved.expiresAtMs,auth.grantExpiresAtMs,auth.expiresAtMs,
      route.observedAtMs+freshness,auth.observedAtMs+freshness);
    if(sample.previousMs>route.observedAtMs||route.observedAtMs>auth.observedAtMs||approved.approvedAtMs>auth.observedAtMs||
      auth.observedAtMs>sample.nowMs||sample.nowMs>=expiresAtMs)return denied('stale');
    return Object.freeze({kind:'prepared',scope,bodyJson:built.bodyJson,bodyDigest,intentDigest,
      approvalId:approved.approvalId,approvalRevision:approved.approvalRevision,approvedAtMs:approved.approvedAtMs,
      authorityObservedAtMs:auth.observedAtMs,routeObservedAtMs:route.observedAtMs,expiresAtMs});
  }catch{return denied('invalid');}
}
