import {isProxy} from 'node:util/types';
import {selectRoute,type RouteDecision} from '../../../packages/core/src/route-planner.ts';
import {decodeRouteReview,type RouteReview} from '../../../packages/ui/model-route-review/model.ts';
type Data=null|boolean|number|string|Data[]|DataRecord;
type DataRecord={readonly [key:string]:Data};
type Budget={values:number;characters:number};
type Approved={scope:string;authorityRevision:number;request:DataRecord};
type Observation=Approved&{snapshot:DataRecord};
export type ModelRouteReview={inspect():RouteReview};
const unavailable=():RouteReview=>({kind:'unavailable',reason:'observation-unavailable'});
const changed=():RouteReview=>({kind:'unavailable',reason:'observation-changed'});
const time=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
function boundedString(value:string,budget:Budget):string{
  budget.characters-=value.length;if(value.length>96||budget.characters<0)throw new Error('Invalid observation.');return value;
}
function copy(value:unknown,budget:Budget={values:80000,characters:8000000},depth=0):Data{
  if(--budget.values<0||depth>8)throw new Error('Invalid observation.');
  if(value===null||typeof value==='boolean')return value;
  if(typeof value==='number'&&Number.isSafeInteger(value))return value;
  if(typeof value==='string')return boundedString(value,budget);
  if(typeof value!=='object'||value===null||isProxy(value))throw new Error('Invalid observation.');
  if(Array.isArray(value)){
    if(Object.getPrototypeOf(value)!==Array.prototype||value.length>256||Reflect.ownKeys(value).length!==value.length+1)throw new Error('Invalid observation.');
    const result:Data[]=[];
    for(let i=0;i<value.length;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d||!d.enumerable||!Object.hasOwn(d,'value'))throw new Error('Invalid observation.');result.push(copy(d.value,budget,depth+1));}
    return result;
  }
  const prototype=Object.getPrototypeOf(value);if(prototype!==Object.prototype&&prototype!==null)throw new Error('Invalid observation.');
  const keys=Reflect.ownKeys(value);if(keys.length>32)throw new Error('Invalid observation.');
  const names:string[]=[];
  for(const key of keys){if(typeof key!=='string')throw new Error('Invalid observation.');names.push(boundedString(key,budget));}
  names.sort();const result:Record<string,Data>=Object.create(null);
  for(const key of names){const d=Object.getOwnPropertyDescriptor(value,key);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))throw new Error('Invalid observation.');result[key]=copy(d.value,budget,depth+1);}
  return result;
}
function object(value:Data|undefined):value is DataRecord{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function exact(value:Data,keys:readonly string[]):DataRecord|undefined{
  if(!object(value)||Object.keys(value).length!==keys.length||!keys.every(k=>Object.hasOwn(value,k)))return;return value;
}
function selection(value:DataRecord):Approved|undefined{
  if(typeof value.scope!=='string'||value.scope.length<1||value.scope.length>64||/[^A-Za-z0-9_-]/.test(value.scope)||!time(value.authorityRevision)||value.authorityRevision<1||!object(value.request))return;
  return {scope:value.scope,authorityRevision:value.authorityRevision,request:value.request};
}
function approval(value:unknown):Approved|undefined{
  const r=exact(copy(value),['scope','authorityRevision','request']);return r&&selection(r);
}
function observation(value:unknown):Observation|undefined{
  const r=exact(copy(value),['scope','authorityRevision','request','snapshot']);if(!r||!object(r.snapshot))return;
  const approved=selection(r);return approved&&{...approved,snapshot:r.snapshot};
}
function signature(value:Approved){return JSON.stringify({scope:value.scope,authorityRevision:value.authorityRevision,request:value.request});}
function project(decision:RouteDecision,request:DataRecord):RouteReview{
  if(decision.kind==='unavailable')return {kind:'unavailable',reason:decision.reason};
  return decodeRouteReview({kind:'selected',provider:decision.binding.provider,model:decision.binding.model,mode:request.mode,pinned:request.pinned,reason:decision.reason,maximumMicroUsd:decision.maximumMicroUsd,p95Ms:decision.p95Ms,quality:decision.quality})??unavailable();
}
export function createModelRouteReview(approved:unknown,readCurrent:()=>unknown,clock:()=>unknown):ModelRouteReview{
  let selected:Approved|undefined;
  try{selected=approval(approved);}catch{return {inspect:()=>({kind:'denied'})};}
  if(!selected)return {inspect:()=>({kind:'denied'})};
  const expected=signature(selected);
  return {inspect(){
    try{
      const before=observation(readCurrent());if(!before||signature(before)!==expected)return {kind:'denied'};
      const start=clock();if(!time(start))return unavailable();
      const first=selectRoute(before.request,before.snapshot,start);
      const after=observation(readCurrent());if(!after||signature(after)!==expected)return {kind:'denied'};
      if(JSON.stringify(before.snapshot)!==JSON.stringify(after.snapshot))return changed();
      const finish=clock();if(!time(finish)||finish<start)return unavailable();
      const last=selectRoute(after.request,after.snapshot,finish);
      if(JSON.stringify(first)!==JSON.stringify(last))return changed();
      const final=observation(readCurrent());if(!final||signature(final)!==expected)return {kind:'denied'};
      if(JSON.stringify(after.snapshot)!==JSON.stringify(final.snapshot))return changed();
      return project(last,final.request);
    }catch{return unavailable();}
  }};
}
