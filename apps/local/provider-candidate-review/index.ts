import {isProxy} from 'node:util/types';
import {inspectProviders,PROVIDERS,type Provider,type RootContext,type InventorySelection,type InventoryResult} from '../../../packages/connectors/provider-inventory/index.ts';
import {absoluteSegments,MAX_ROOTS} from '../../../packages/connectors/provider-inventory/directory.ts';
import {decodeCandidateReview,type CandidateReview} from '../../../packages/ui/provider-candidate-review/model.ts';
type Approved = {scope:string;revision:number;context:RootContext;selection:InventorySelection};
export type ProviderCandidateReview = {inspect():CandidateReview};
function record(value:unknown,required:readonly string[],optional:readonly string[]=[]):Record<string,unknown>|undefined{
  if(typeof value!=='object'||value===null||isProxy(value)||Array.isArray(value))return;
  const p=Object.getPrototypeOf(value);if(p!==Object.prototype&&p!==null)return;
  const keys=Reflect.ownKeys(value);
  if(!required.every(k=>keys.includes(k))||keys.some(k=>typeof k!=='string'||(!required.includes(k)&&!optional.includes(k))))return;
  const result:Record<string,unknown>=Object.create(null);
  for(const k of keys){if(typeof k!=='string')return;const d=Object.getOwnPropertyDescriptor(value,k);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;result[k]=d.value;}
  return result;
}
function dense(value:unknown,max:number):unknown[]|undefined{
  if(typeof value!=='object'||value===null||isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length<1||value.length>max)return;
  if(Reflect.ownKeys(value).length!==value.length+1)return;
  const result:unknown[]=[];
  for(let i=0;i<value.length;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;result.push(d.value);}
  return result;
}
function id(value:unknown):value is string{return typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value);}
function provider(value:unknown):value is Provider{return typeof value==='string'&&(PROVIDERS as readonly string[]).includes(value);}
function snapshot(value:unknown):Approved|undefined{
  const input=record(value,['scope','revision','context','selection']);
  if(!input||!id(input.scope)||typeof input.revision!=='number'||!Number.isSafeInteger(input.revision)||input.revision<1)return;
  const context=record(input.context,['host','consent','roots']);
  if(!context||!id(context.host)||context.consent!==true)return;
  const values=dense(context.roots,MAX_ROOTS);if(!values)return;
  const roots:string[]=[];
  for(const value of values){if(typeof value!=='string'||!absoluteSegments(value)||roots.includes(value))return;roots.push(value);}
  const selection=record(input.selection,['providers'],['custom']);if(!selection)return;
  const values2=dense(selection.providers,PROVIDERS.length);if(!values2)return;
  const providers:Provider[]=[];
  for(const value of values2){if(!provider(value)||providers.includes(value))return;providers.push(value);}
  const choices:InventorySelection={providers};
  if(Object.hasOwn(selection,'custom')){
    const custom=record(selection.custom,[],providers);if(!custom)return;
    const paths:Partial<Record<Provider,string>>={};
    for(const provider of providers){
      if(!Object.hasOwn(custom,provider))continue;
      const path=custom[provider];if(typeof path!=='string'||!absoluteSegments(path)||!roots.includes(path.slice(0,path.lastIndexOf('/'))))return;
      paths[provider]=path;
    }
    choices.custom=paths;
  }
  return {scope:input.scope,revision:input.revision,context:{host:context.host,consent:true,roots},selection:choices};
}
function project(result:InventoryResult,approved:Approved):CandidateReview{
  switch(result.kind){
    case 'denied':return {kind:'denied'};
    case 'unsupported-host':return {kind:'unsupported-host'};
    case 'invalid-request':case 'inventory-unavailable':return {kind:'unavailable'};
    case 'inventory':{
      if(result.host!==approved.context.host||result.providers.length!==approved.selection.providers.length)return {kind:'unavailable'};
      for(let i=0;i<result.providers.length;i++){
        const p=result.providers[i];if(p.provider!==approved.selection.providers[i])return {kind:'unavailable'};
        const custom=approved.selection.custom?.[p.provider];
        if(custom!==undefined){const root=approved.context.roots.indexOf(custom.slice(0,custom.lastIndexOf('/')));if(p.attempts.length!==1||p.attempts[0].source!=='custom'||p.attempts[0].root!==root)return {kind:'unavailable'};}
        else if(p.attempts.length!==approved.context.roots.length||p.attempts.some((a,j)=>a.root!==j||a.source!=='documented'))return {kind:'unavailable'};
      }
      return decodeCandidateReview({kind:'inventory',version:result.version,connection:result.connection,providers:result.providers})??{kind:'unavailable'};
    }
  }
}
export function createProviderCandidateReview(approved:unknown,readCurrent:()=>unknown):ProviderCandidateReview{
  let selected:Approved|undefined;
  try{selected=snapshot(approved);}catch{return {inspect:()=>({kind:'denied'})};}
  if(!selected)return {inspect:()=>({kind:'denied'})};
  const bound=selected;
  const exact=JSON.stringify(bound);
  const matches=()=>{const current=snapshot(readCurrent());return current!==undefined&&JSON.stringify(current)===exact;};
  return {inspect(){
    try{
      if(!matches())return {kind:'denied'};
      const result=inspectProviders(bound.context,bound.selection);
      if(!matches())return {kind:'denied'};
      return project(result,bound);
    }catch{return {kind:'unavailable'};}
  }};
}
