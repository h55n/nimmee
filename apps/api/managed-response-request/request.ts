import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {id as ledgerIdCodec} from '../../../packages/contracts/v1/codec.ts';

const scopeFields=['workspace','epoch','run','step','attempt','request','route','provider','account','model',
  'bindingRevision','registryRevision','priceRevision','authorityRevision'] as const;
type Scope=Readonly<Record<typeof scopeFields[number],string>>;
type Route=Readonly<{scope:Scope,maxOutputTokens:number,observedAtMs:number,expiresAtMs:number}>;
type Failure=Readonly<{kind:'unavailable',reason:'invalid'|'stale'|'authority_mismatch'}>;
type Digests=Readonly<{scope:Scope,bodyDigest:string,intentDigest:string}>;
type Description=Digests&Readonly<{kind:'described'}>;
type Prepared=Digests&Readonly<{kind:'prepared',bodyJson:string,routeObservedAtMs:number,authorityObservedAtMs:number,expiresAtMs:number}>;
type Internal=Digests&Readonly<{route:Route,bodyJson:string}>;
const operation='managed.responses.prepare';
const freshness=5000,maxTime=253402300799999;
const maxUserBytes=32768,maxDeveloperBytes=8192,maxBodyBytes=65536,maxOutputTokens=131072;
const denied=(reason:Failure['reason']):Failure=>Object.freeze({kind:'unavailable',reason});
const hash=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex');
const validDigest=(v:unknown):v is string=>typeof v==='string'&&v.length===64&&!/[^a-f0-9]/.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&v.length<=96&&/^[A-Za-z0-9]/.test(v)&&!/[^A-Za-z0-9_.:-]/.test(v);
const ledgerId=(v:unknown):v is string=>{try{ledgerIdCodec.read(v);return true;}catch{return false;}};
const model=(v:unknown):v is string=>id(v)&&!v.includes(':');
const ordinal=(v:unknown):v is string=>typeof v==='string'&&v.length<=18&&/^[1-9]/.test(v)&&!/[^0-9]/.test(v);
const safeTime=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=maxTime&&!Object.is(v,-0);
const observation=safeTime;
const validCap=(v:unknown):v is number=>safeTime(v)&&v>0&&v<=maxOutputTokens;
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&
  !/[\uD800-\uDFFF]/u.test(v)&&Buffer.byteLength(v,'utf8')<=max;

function exact<const K extends readonly string[]>(value:unknown,fields:K):Record<K[number],unknown>|null{
  if(value===null||typeof value!=='object'||types.isProxy(value)||Array.isArray(value))return null;
  const proto=Object.getPrototypeOf(value);
  if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(value).length!==fields.length)return null;
  const out=Object.create(null) as Record<K[number],unknown>;
  for(const key of fields){
    const d=Object.getOwnPropertyDescriptor(value,key);
    if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return null;
    out[key as K[number]]=d.value;
  }
  return out;
}
function scopeOf(value:unknown):Scope|null{
  const fields=exact(value,scopeFields);
  if(!fields||!['workspace','run','step','attempt'].every(key=>ledgerId(fields[key as keyof Scope]))||
    !['request','route','account','bindingRevision','registryRevision','priceRevision'].every(key=>id(fields[key as keyof Scope]))||
    fields.provider!=='openai'||!model(fields.model)||
    !ordinal(fields.epoch)||!ordinal(fields.authorityRevision))return null;
  return Object.freeze(fields as Scope);
}
function routeOf(value:unknown):Route|null{
  const fields=exact(value,['scope','maxOutputTokens','observedAtMs','expiresAtMs']);
  if(!fields||!validCap(fields.maxOutputTokens)||!observation(fields.observedAtMs)||!safeTime(fields.expiresAtMs)||
    fields.expiresAtMs<=fields.observedAtMs)return null;
  const scope=scopeOf(fields.scope);
  return scope?Object.freeze({scope,maxOutputTokens:fields.maxOutputTokens,observedAtMs:fields.observedAtMs,expiresAtMs:fields.expiresAtMs}):null;
}
function material(routeInput:unknown,userText:unknown,trustedDeveloperText:unknown):Internal|null{
  const route=routeOf(routeInput);
  if(!route||!text(userText,maxUserBytes)||(trustedDeveloperText!==null&&!text(trustedDeveloperText,maxDeveloperBytes)))return null;
  const input=trustedDeveloperText===null?[{role:'user',content:userText}]:
    [{role:'developer',content:trustedDeveloperText},{role:'user',content:userText}];
  const bodyJson=JSON.stringify({model:route.scope.model,input,stream:true,store:false,max_output_tokens:route.maxOutputTokens});
  if(Buffer.byteLength(bodyJson,'utf8')>maxBodyBytes)return null;
  const bodyDigest=hash(bodyJson);
  const intentDigest=hash(JSON.stringify(['nimmee.managed.responses.request.v1',scopeFields.map(key=>route.scope[key]),route.maxOutputTokens,bodyDigest]));
  return {route,scope:route.scope,bodyJson,bodyDigest,intentDigest};
}
export function describeIntent(route:unknown,userText:unknown,trustedDeveloperText:unknown):Description|Failure{
  try{
    const built=material(route,userText,trustedDeveloperText);
    return built?Object.freeze({kind:'described',scope:built.scope,bodyDigest:built.bodyDigest,intentDigest:built.intentDigest}):denied('invalid');
  }catch{return denied('invalid');}
}
export function prepareRequest(routeInput:unknown,userText:unknown,trustedDeveloperText:unknown,authority:unknown,clock:unknown):Prepared|Failure{
  try{
    const built=material(routeInput,userText,trustedDeveloperText);
    const auth=exact(authority,['operation','scope','bodyDigest','intentDigest','routeObservedAtMs','routeExpiresAtMs','observedAtMs','expiresAtMs']);
    const time=exact(clock,['previousMs','nowMs']);
    if(!built||!auth||!time||!validDigest(auth.bodyDigest)||!validDigest(auth.intentDigest)||
      !observation(auth.observedAtMs)||!safeTime(auth.expiresAtMs)||auth.expiresAtMs<=auth.observedAtMs||
      !observation(auth.routeObservedAtMs)||!safeTime(auth.routeExpiresAtMs)||
      !safeTime(time.previousMs)||!safeTime(time.nowMs))return denied('invalid');
    const scope=scopeOf(auth.scope);
    if(!scope)return denied('invalid');
    const {route}=built;
    if(auth.operation!==operation||!scopeFields.every(key=>scope[key]===built.scope[key])||
      auth.bodyDigest!==built.bodyDigest||auth.intentDigest!==built.intentDigest||
      auth.routeObservedAtMs!==route.observedAtMs||auth.routeExpiresAtMs!==route.expiresAtMs)return denied('authority_mismatch');
    const expiresAtMs=Math.min(maxTime,route.expiresAtMs,auth.expiresAtMs,route.observedAtMs+freshness,auth.observedAtMs+freshness);
    if(time.previousMs>route.observedAtMs||route.observedAtMs>auth.observedAtMs||auth.observedAtMs>time.nowMs||
      time.nowMs>=expiresAtMs)return denied('stale');
    return Object.freeze({kind:'prepared',scope:built.scope,bodyJson:built.bodyJson,bodyDigest:built.bodyDigest,
      intentDigest:built.intentDigest,routeObservedAtMs:route.observedAtMs,authorityObservedAtMs:auth.observedAtMs,expiresAtMs});
  }catch{return denied('invalid');}
}
