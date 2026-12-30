export const providerNames = ['codex','claude','gemini','opencode','ollama'] as const;
export type ProviderName = typeof providerNames[number];
const attemptStates = ['candidate','missing','not-executable','unsafe-file','inaccessible','root-unavailable'] as const;
export type AttemptState = typeof attemptStates[number];
export type CandidateAttempt = {root:number;source:'documented'|'custom';state:AttemptState};
export type ProviderSummary = 'candidate-found'|'no-candidate'|'indeterminate';
export type CandidateProvider = {provider:ProviderName;state:ProviderSummary;attempts:CandidateAttempt[]};
export type CandidateReview = {kind:'denied'}|{kind:'unsupported-host'}|{kind:'unavailable'}|{kind:'inventory';version:'unverified';connection:'untested';providers:CandidateProvider[]};
function object(value:unknown, keys:readonly string[]):Record<string,unknown>|undefined {
  if(typeof value!=='object'||value===null||Array.isArray(value))return;
  const p=Object.getPrototypeOf(value);
  if(p!==Object.prototype&&p!==null)return;
  const own=Reflect.ownKeys(value);
  if(own.length!==keys.length||!keys.every(k=>own.includes(k)))return;
  const result:Record<string,unknown>=Object.create(null);
  for(const k of keys){const d=Object.getOwnPropertyDescriptor(value,k);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;result[k]=d.value;}
  return result;
}
function dense(value:unknown,max:number):unknown[]|undefined{
  if(!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length<1||value.length>max)return;
  const length=Object.getOwnPropertyDescriptor(value,'length');
  if(!length||!Object.hasOwn(length,'value')||length.value!==value.length||Reflect.ownKeys(value).length!==value.length+1)return;
  const result:unknown[]=[];
  for(let i=0;i<value.length;i++){const d=Object.getOwnPropertyDescriptor(value,String(i));if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return;result.push(d.value);}
  return result;
}
export function providerName(value:unknown):value is ProviderName{return typeof value==='string'&&(providerNames as readonly string[]).includes(value);}
function attemptState(value:unknown):value is AttemptState{return typeof value==='string'&&(attemptStates as readonly string[]).includes(value);}
export function summarize(attempts:readonly CandidateAttempt[]):ProviderSummary{
  return attempts.some(a=>a.state==='candidate')?'candidate-found':attempts.every(a=>a.state==='missing'||a.state==='not-executable')?'no-candidate':'indeterminate';
}
export function decodeCandidateReview(value:unknown):CandidateReview|undefined{
  try{
    const single=object(value,['kind']);
    if(single?.kind==='denied'||single?.kind==='unsupported-host'||single?.kind==='unavailable')return {kind:single.kind};
    const r=object(value,['kind','version','connection','providers']);
    if(!r||r.kind!=='inventory'||r.version!=='unverified'||r.connection!=='untested')return;
    const entries=dense(r.providers,providerNames.length);if(!entries)return;
    const providers:CandidateProvider[]=[];
    let documentedCount:number|undefined;
    let customMax=-1;
    for(const value of entries){
      const entry=object(value,['provider','state','attempts']);if(!entry||!providerName(entry.provider)||providers.some(p=>p.provider===entry.provider))return;
      const source=dense(entry.attempts,8);if(!source)return;
      const attempts:CandidateAttempt[]=[];
      for(const item of source){const a=object(item,['root','source','state']);if(!a||typeof a.root!=='number'||!Number.isSafeInteger(a.root)||a.root<0||a.root>=8||(a.source!=='documented'&&a.source!=='custom')||!attemptState(a.state))return;attempts.push({root:a.root,source:a.source,state:a.state});}
      if(attempts[0].source==='custom'){
        if(attempts.length!==1)return;
        customMax=Math.max(customMax,attempts[0].root);
      }else{
        if(attempts.some((a,i)=>a.source!=='documented'||a.root!==i)||(documentedCount!==undefined&&documentedCount!==attempts.length))return;
        documentedCount=attempts.length;
      }
      const state=summarize(attempts);if(entry.state!==state)return;
      providers.push({provider:entry.provider,state,attempts});
    }
    if(documentedCount!==undefined&&customMax>=documentedCount)return;
    return {kind:'inventory',version:'unverified',connection:'untested',providers};
  }catch{return;}
}
