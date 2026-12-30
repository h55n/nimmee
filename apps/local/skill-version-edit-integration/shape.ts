export const BODY_LIMIT=270_336;
export type Text=Readonly<{title:string;markdown:string}>;
export type Snapshot=Readonly<{revision:number;digest:string;text:Text}>;
export type Loaded=Readonly<Snapshot&{ticket:string}>;
export type ReviewView=Readonly<{ticket:string;previous:Snapshot;candidate:Text;contentDigest:string}>;
export type ApprovalView=Readonly<{ticket:string;approved:boolean}>;
export type ResultView=Readonly<{ticket:string;state:'confirmed'|'observed';current:Snapshot}>;
function need(value:unknown):asserts value{if(!value)throw new Error('Invalid skill observation');}
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  need(raw!==null&&typeof raw==='object'&&!Array.isArray(raw));const proto=Object.getPrototypeOf(raw);need(proto===Object.prototype||proto===null);
  const fields=Object.getOwnPropertyDescriptors(raw);need(Reflect.ownKeys(fields).length===keys.length);
  return Object.fromEntries(keys.map(key=>{const e=fields[key];need(Object.hasOwn(fields,key)&&e?.enumerable&&Object.hasOwn(e,'value'));return [key,e.value];}));
}
function bounded(value:unknown,max:number,multi:boolean):string{
  need(typeof value==='string'&&value.length>0&&value.length<=max&&!(multi?/[\u0000-\u0008\u000b-\u001f\u007f\uD800-\uDFFF]/u:/[\u0000-\u001f\u007f\uD800-\uDFFF]/u).test(value)&&new TextEncoder().encode(value).length<=max);return value;
}
export function parseText(raw:unknown):Text{const v=exact(raw,['title','markdown']);return Object.freeze({title:bounded(v.title,512,false),markdown:bounded(v.markdown,65_536,true)});}
export function nativeText(raw:unknown):Text{const v=exact(raw,['title','markdown','declaredTools']);need(Array.isArray(v.declaredTools)&&v.declaredTools.length===0&&Reflect.ownKeys(v.declaredTools).length===1);return parseText({title:v.title,markdown:v.markdown});}
export function ticket(value:unknown):value is string{return typeof value==='string'&&value.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);}
function checkedTicket(value:unknown):string{need(ticket(value));return value;}
export function digest(value:unknown):value is string{return typeof value==='string'&&value.length===64&&/^[0-9a-f]{64}$/u.test(value);}
export function parseSnapshot(raw:unknown):Snapshot{const v=exact(raw,['revision','digest','text']);need(typeof v.revision==='number'&&Number.isSafeInteger(v.revision)&&v.revision>0&&v.revision<Number.MAX_SAFE_INTEGER&&digest(v.digest));return Object.freeze({revision:v.revision,digest:v.digest,text:parseText(v.text)});}
export function parseLoaded(raw:unknown):Loaded{const v=exact(raw,['ticket','revision','digest','text']);return Object.freeze({ticket:checkedTicket(v.ticket),...parseSnapshot({revision:v.revision,digest:v.digest,text:v.text})});}
export function parseEdit(raw:unknown){const v=exact(raw,['selection','title','markdown']);return Object.freeze({selection:checkedTicket(v.selection),text:parseText({title:v.title,markdown:v.markdown})});}
export function parseTicket(raw:unknown):string{return checkedTicket(exact(raw,['ticket']).ticket);}
export function parseReview(raw:unknown):ReviewView{const v=exact(raw,['ticket','previous','candidate','contentDigest']);need(digest(v.contentDigest));return Object.freeze({ticket:checkedTicket(v.ticket),previous:parseSnapshot(v.previous),candidate:parseText(v.candidate),contentDigest:v.contentDigest});}
export function parseApproval(raw:unknown):ApprovalView{const v=exact(raw,['ticket','approved']);need(typeof v.approved==='boolean');return Object.freeze({ticket:checkedTicket(v.ticket),approved:v.approved});}
export function parseResult(raw:unknown):ResultView{const v=exact(raw,['ticket','state','current']);need(v.state==='confirmed'||v.state==='observed');return Object.freeze({ticket:checkedTicket(v.ticket),state:v.state,current:parseSnapshot(v.current)});}
export function parseCancelled(raw:unknown):boolean{const v=exact(raw,['cancelled']);need(v.cancelled===true);return true;}
export function sameText(a:Text,b:Text):boolean{return a.title===b.title&&a.markdown===b.markdown;}
export function sameSnapshot(a:Snapshot,b:Snapshot):boolean{return a.revision===b.revision&&a.digest===b.digest&&sameText(a.text,b.text);}
