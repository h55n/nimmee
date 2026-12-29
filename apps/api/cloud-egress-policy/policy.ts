import {createHash} from 'node:crypto';
import {types} from 'node:util';
import {id as ledgerIdCodec} from '../../../packages/contracts/v1/codec.ts';

const idFields=['workspace','agent','run','session','route','request'] as const;
const revisionFields=['epoch','routeRevision','grantRevision','policyRevision','authorityRevision','resolverRevision','networkRevision'] as const;
const scopeFields=[...idFields,...revisionFields,'method'] as const;
type Scope=Readonly<Record<typeof idFields[number]|typeof revisionFields[number],string>&{method:'GET'}>;
type Route=Readonly<{scope:Scope,origin:string,requestUrl:string,hostname:string,observedAtMs:number,expiresAtMs:number,requestDigest:string}>;
type Resolution=Readonly<{scope:Scope,hostname:string,observationId:string,selectedIPv4:string,resolverDigest:string,observedAtMs:number,expiresAtMs:number}>;
type Failure=Readonly<{kind:'unavailable',reason:'invalid'|'denied'|'authority_mismatch'|'stale'}>;
type Description=Readonly<{kind:'described',scope:Scope,requestDigest:string}>;
type Pin=Readonly<{kind:'pin_observed',scope:Scope,requestDigest:string,resolverDigest:string,hostname:string,ipv4:string,port:443,
  routeObservedAtMs:number,resolverObservedAtMs:number,authorityObservedAtMs:number,expiresAtMs:number}>;
const freshness=5000,maxTime=253402300799999,maxUrl=2048,maxAnswers=16;
const operation='cloud.egress.https.get.preflight';
const registrySnapshot='iana-ipv4-2026-12-08-v1';
const denied=(reason:Failure['reason']):Failure=>Object.freeze({kind:'unavailable',reason});
const hash=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex');
const digest=(v:unknown):v is string=>typeof v==='string'&&v.length===64&&!/[^a-f0-9]/.test(v);
const id=(v:unknown):v is string=>{try{ledgerIdCodec.read(v);return true;}catch{return false;}};
const ordinal=(v:unknown):v is string=>typeof v==='string'&&v.length<=18&&/^[1-9]/.test(v)&&!/[^0-9]/.test(v);
const time=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=maxTime&&!Object.is(v,-0);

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
  if(!fields||!idFields.every(key=>id(fields[key]))||!revisionFields.every(key=>ordinal(fields[key]))||fields.method!=='GET')return null;
  return Object.freeze(fields as Scope);
}
const sameScope=(a:Scope,b:Scope)=>scopeFields.every(key=>a[key]===b[key]);
const specialSuffix=new Set(['arpa','alt','onion','local','localhost','test','invalid','example','internal','home','lan','corp']);
const specialLabel=new Set(['local','localhost','internal','metadata','instance-data']);
const specialNames=['example.com','example.net','example.org'];
function canonicalHost(input:unknown):input is string{
  if(typeof input!=='string'||input.length>253||!/^[a-z0-9]/.test(input)||/[^a-z0-9.-]/.test(input))return false;
  const labels=input.split('.');
  if(labels.length<2||labels.some(label=>label.length<1||label.length>63||!(/^[a-z0-9]/.test(label)&&/[a-z0-9]$/.test(label))||
    label.startsWith('xn--')||specialLabel.has(label)))return false;
  const suffix=labels[labels.length-1];
  return suffix.length>=2&&!/[^a-z]/.test(suffix)&&!specialSuffix.has(suffix)&&
    !specialNames.some(name=>input===name||input.endsWith('.'+name));
}
function target(origin:unknown,url:unknown):{origin:string,url:string,hostname:string}|null{
  if(typeof origin!=='string'||typeof url!=='string'||origin.length>261||url.length>maxUrl||
    !origin.startsWith('https://')||!url.startsWith(origin+'/'))return null;
  const hostname=origin.slice(8);
  if(!canonicalHost(hostname))return null;
  const path=url.slice(origin.length);
  if(path!=='/'){
    if(/[^A-Za-z0-9._~/-]/.test(path))return null;
    const segments=path.slice(1).split('/');
    if(segments.some(segment=>!segment||segment==='.'||segment==='..'))return null;
  }
  const parsed=new URL(url);
  if(parsed.href!==url||parsed.origin!==origin||parsed.hostname!==hostname||parsed.port!==''||
    parsed.username!==''||parsed.password!==''||parsed.search!==''||parsed.hash!=='')return null;
  return {origin,url,hostname};
}
function routeOf(value:unknown):Route|null{
  const fields=exact(value,['scope','origin','requestUrl','observedAtMs','expiresAtMs']);
  if(!fields||!time(fields.observedAtMs)||!time(fields.expiresAtMs)||fields.observedAtMs>=fields.expiresAtMs)return null;
  const scope=scopeOf(fields.scope),destination=target(fields.origin,fields.requestUrl);
  if(!scope||!destination)return null;
  const requestDigest=hash(JSON.stringify(['nimmee.cloud.egress.https.request.v1',scopeFields.map(key=>scope[key]),
    destination.origin,destination.url]));
  return Object.freeze({scope,origin:destination.origin,requestUrl:destination.url,hostname:destination.hostname,
    observedAtMs:fields.observedAtMs,expiresAtMs:fields.expiresAtMs,requestDigest});
}
function ipv4(input:unknown):number|null{
  if(typeof input!=='string'||input.length>15||/[^0-9.]/.test(input))return null;
  const parts=input.split('.');
  if(parts.length!==4)return null;
  let value=0;
  for(const part of parts){
    if(!part||part.length>3||(part.length>1&&part.startsWith('0'))||Number(part)>255)return null;
    value=value*256+Number(part);
  }
  return value;
}
const blockedRanges:readonly (readonly [string,number])[]=[
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],
  ['192.0.0.0',24],['192.0.2.0',24],['192.31.196.0',24],['192.52.193.0',24],['192.88.99.0',24],
  ['192.168.0.0',16],['192.175.48.0',24],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],
  ['224.0.0.0',4],['240.0.0.0',4],['168.63.129.16',32]
];
const deniedRanges=blockedRanges.map(([address,bits])=>({lower:ipv4(address)!,size:2**(32-bits)}));
function admittedIPv4(value:unknown):value is string{
  const number=ipv4(value);
  return number!==null&&!deniedRanges.some(({lower,size})=>number>=lower&&number<lower+size);
}
function answerList(value:unknown):string[]|null{
  if(value===null||typeof value!=='object'||types.isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||
    value.length<1||value.length>maxAnswers||Reflect.ownKeys(value).length!==value.length+1)return null;
  const out:string[]=[];
  for(let i=0;i<value.length;i++){
    const d=Object.getOwnPropertyDescriptor(value,String(i));
    if(!d||!d.enumerable||!Object.hasOwn(d,'value')||!admittedIPv4(d.value)||out.includes(d.value))return null;
    out.push(d.value);
  }
  return out;
}
function resolutionOf(value:unknown,route:Route):Resolution|Failure{
  const fields=exact(value,['scope','requestDigest','hostname','observationId','status','networkClass','aliases','registrySnapshot',
    'answers','selectedIPv4','observedAtMs','expiresAtMs']);
  if(!fields||!digest(fields.requestDigest)||!id(fields.observationId)||!canonicalHost(fields.hostname)||
    !time(fields.observedAtMs)||!time(fields.expiresAtMs)||fields.observedAtMs>=fields.expiresAtMs)return denied('invalid');
  const scope=scopeOf(fields.scope);
  if(!scope)return denied('invalid');
  if(!sameScope(scope,route.scope)||fields.requestDigest!==route.requestDigest||fields.hostname!==route.hostname)return denied('authority_mismatch');
  if(fields.status!=='complete_a_only'||fields.networkClass!=='public_unicast'||fields.aliases!=='none'||
    fields.registrySnapshot!==registrySnapshot)return denied('denied');
  const answers=answerList(fields.answers);
  if(!answers||!admittedIPv4(fields.selectedIPv4)||!answers.includes(fields.selectedIPv4))return denied('denied');
  const resolverDigest=hash(JSON.stringify(['nimmee.cloud.egress.resolver.v1',scopeFields.map(key=>scope[key]),
    fields.requestDigest,fields.hostname,fields.observationId,fields.status,fields.networkClass,fields.aliases,fields.registrySnapshot,
    answers,fields.selectedIPv4,fields.observedAtMs,fields.expiresAtMs]));
  return Object.freeze({scope,hostname:fields.hostname,observationId:fields.observationId,selectedIPv4:fields.selectedIPv4,
    resolverDigest,observedAtMs:fields.observedAtMs,expiresAtMs:fields.expiresAtMs});
}
export function describeRequest(routeInput:unknown):Description|Failure{
  try{
    const route=routeOf(routeInput);
    return route?Object.freeze({kind:'described',scope:route.scope,requestDigest:route.requestDigest}):denied('invalid');
  }catch{return denied('invalid');}
}
export function preflight(routeInput:unknown,candidateUrl:unknown,resolverInput:unknown,authority:unknown,clock:unknown):Pin|Failure{
  try{
    const route=routeOf(routeInput);
    const auth=exact(authority,['operation','decision','scope','origin','requestUrl','requestDigest','routeObservedAtMs','routeExpiresAtMs',
      'resolverObservationId','resolverDigest','resolverObservedAtMs','resolverExpiresAtMs','grantExpiresAtMs','observedAtMs','expiresAtMs']);
    const sample=exact(clock,['previousMs','nowMs']);
    if(!route||!auth||!sample||!digest(auth.requestDigest)||!digest(auth.resolverDigest)||!id(auth.resolverObservationId)||
      !time(auth.routeObservedAtMs)||!time(auth.routeExpiresAtMs)||!time(auth.resolverObservedAtMs)||!time(auth.resolverExpiresAtMs)||
      !time(auth.grantExpiresAtMs)||!time(auth.observedAtMs)||!time(auth.expiresAtMs)||auth.observedAtMs>=auth.expiresAtMs||
      !time(sample.previousMs)||!time(sample.nowMs))return denied('invalid');
    if(typeof candidateUrl!=='string'||candidateUrl!==route.requestUrl)return denied('authority_mismatch');
    const scope=scopeOf(auth.scope);
    if(!scope)return denied('invalid');
    if(auth.operation!==operation||auth.decision!=='allowed'||!sameScope(scope,route.scope)||auth.origin!==route.origin||
      auth.requestUrl!==route.requestUrl||auth.requestDigest!==route.requestDigest||
      auth.routeObservedAtMs!==route.observedAtMs||auth.routeExpiresAtMs!==route.expiresAtMs)return denied('authority_mismatch');
    const resolver=resolutionOf(resolverInput,route);
    if('kind' in resolver)return resolver;
    if(auth.resolverObservationId!==resolver.observationId||auth.resolverDigest!==resolver.resolverDigest||
      auth.resolverObservedAtMs!==resolver.observedAtMs||auth.resolverExpiresAtMs!==resolver.expiresAtMs)return denied('authority_mismatch');
    const expiresAtMs=Math.min(maxTime,route.expiresAtMs,resolver.expiresAtMs,auth.expiresAtMs,auth.grantExpiresAtMs,
      route.observedAtMs+freshness,resolver.observedAtMs+freshness,auth.observedAtMs+freshness);
    if(sample.previousMs>route.observedAtMs||route.observedAtMs>resolver.observedAtMs||resolver.observedAtMs>auth.observedAtMs||
      auth.observedAtMs>sample.nowMs||sample.nowMs>=expiresAtMs)return denied('stale');
    return Object.freeze({kind:'pin_observed',scope:route.scope,requestDigest:route.requestDigest,resolverDigest:resolver.resolverDigest,
      hostname:route.hostname,ipv4:resolver.selectedIPv4,port:443,routeObservedAtMs:route.observedAtMs,
      resolverObservedAtMs:resolver.observedAtMs,authorityObservedAtMs:auth.observedAtMs,expiresAtMs});
  }catch{return denied('invalid');}
}
