export const BODY_LIMIT=131072;
const bad=():never=>{throw new Error('Invalid fixture response');};
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return bad();
  const d=Object.getOwnPropertyDescriptors(raw);
  if(Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))return bad();
  return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function text(raw:unknown,max:number,empty=false,multiline=false):string{
  const invalid=multiline?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u:/[\u0000-\u001f\u007f\uD800-\uDFFF]/u;
  return typeof raw==='string'&&raw.length<=2*max&&Array.from(raw).length<=max&&!invalid.test(raw)&&(empty||!!raw.trim())?raw:bad();
}
const revision=(raw:unknown)=>typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>0?raw:bad();
const member=<T extends string>(raw:unknown,options:readonly T[]):T=>options.find(x=>x===raw)??bad();
const bool=(raw:unknown)=>typeof raw==='boolean'?raw:bad();
const token=(raw:unknown)=>typeof raw==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(raw)?raw:bad();
export function parsePrepare(raw:unknown){const r=exact(raw,['revision','name','copyInstructions']);return Object.freeze({revision:revision(r.revision),name:text(r.name,80),copyInstructions:bool(r.copyInstructions)});}
export function parseSelection(raw:unknown){const r=exact(raw,['plan']);return Object.freeze({plan:token(r.plan)});}
function profile(raw:unknown){
  const p=exact(raw,['name','job','instructions','avatar','color','backdrop','notifications']);
  if(typeof p.color!=='string'||!/^#[a-f0-9]{6}$/u.test(p.color)||p.notifications!=='off')return bad();
  return Object.freeze({name:text(p.name,80),job:text(p.job,160),instructions:text(p.instructions,16384,true,true),
    avatar:member(p.avatar,['initials','spark','leaf','sun','moon','stone'] as const),color:p.color,
    backdrop:member(p.backdrop,['plain','dawn','graphite','linen'] as const),notifications:'off' as const});
}
function result(raw:unknown){const r=exact(raw,['name','revision','observation']);if(r.revision!==1)return bad();return Object.freeze({name:text(r.name,80),revision:1 as const,observation:token(r.observation)});}
export function parseState(raw:unknown){const r=exact(raw,['sourceName','sourceRevision','lastCopy']);return Object.freeze({sourceName:text(r.sourceName,80),sourceRevision:revision(r.sourceRevision),lastCopy:r.lastCopy===null?null:result(r.lastCopy)});}
export function parseReview(raw:unknown){const r=exact(raw,['plan','observation','sourceRevision','copyInstructions','profile']),p=profile(r.profile),copyInstructions=bool(r.copyInstructions);if(!copyInstructions&&p.instructions!=='')return bad();const plan=token(r.plan),observation=token(r.observation);if(plan===observation)return bad();return Object.freeze({plan,observation,sourceRevision:revision(r.sourceRevision),copyInstructions,profile:p});}
export function parseResult(raw:unknown){return result(raw);}
export type Prepare=ReturnType<typeof parsePrepare>;
export type Review=ReturnType<typeof parseReview>;
export type State=ReturnType<typeof parseState>;
