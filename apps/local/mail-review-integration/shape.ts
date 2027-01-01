export const RESPONSE_LIMIT=196_608;
type Ready=Readonly<{contentType:'text/plain'|'application/json';length:number;state:'ready'}>;
export type Review=Readonly<{revision:number;to:readonly string[];cc:readonly string[];bcc:readonly string[];subject:string;body:string;noRecipients:boolean;attachments:readonly Ready[]}>;
function need(value:unknown):asserts value{if(!value)throw new Error('Review unavailable');}
function object(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  need(raw!==null&&typeof raw==='object'&&!Array.isArray(raw));const p=Object.getPrototypeOf(raw);need(p===Object.prototype||p===null);
  const descriptors=Object.getOwnPropertyDescriptors(raw);need(Reflect.ownKeys(descriptors).length===keys.length);
  return Object.fromEntries(keys.map(k=>{const d=descriptors[k];need(Object.hasOwn(descriptors,k)&&d?.enumerable&&Object.hasOwn(d,'value'));return [k,d.value];}));
}
function list(raw:unknown,max:number):unknown[]{
  need(Array.isArray(raw)&&raw.length<=max&&Reflect.ownKeys(raw).length===raw.length+1);
  return Array.from({length:raw.length},(_,i)=>{const d=Object.getOwnPropertyDescriptor(raw,String(i));need(d?.enumerable&&Object.hasOwn(d,'value'));return d.value;});
}
function literal(raw:unknown,max:number,forbidden:RegExp):string{
  need(typeof raw==='string'&&raw.length<=max&&!forbidden.test(raw));const bytes=new TextEncoder().encode(raw);
  need(bytes.length<=max&&new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)===raw);return raw;
}
function recipients(raw:unknown,seen:Set<string>):readonly string[]{
  return Object.freeze(list(raw,64).map(v=>{need(typeof v==='string'&&v.length<=254&&!/[^\x21-\x7e]/u.test(v));const parts=v.split('@');
    need(parts.length===2&&parts[0].length<=64&&/^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*(?![\s\S])/u.test(parts[0]));
    const labels=parts[1].split('.');need(parts[1]===parts[1].toLowerCase()&&labels.length>=2&&labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?![\s\S])/u.test(label)));
    const lower=v.toLowerCase();need(seen.size<64&&!seen.has(lower));seen.add(lower);return v;}));
}
export function parseReview(raw:unknown):Review{
  const v=object(raw,['revision','to','cc','bcc','subject','body','noRecipients','attachments']);
  const revision=v.revision;need(typeof revision==='number'&&Number.isSafeInteger(revision)&&revision>=1&&revision<=2147483647);
  const seen=new Set<string>(),to=recipients(v.to,seen),cc=recipients(v.cc,seen),bcc=recipients(v.bcc,seen);
  need(v.noRecipients===(seen.size===0));
  const subject=literal(v.subject,512,/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u),body=literal(v.body,65536,/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u);
  const attachments=Object.freeze(list(v.attachments,16).map(rawItem=>{const item=object(rawItem,['contentType','length','state']);const {contentType,length,state}=item;
    need((contentType==='text/plain'||contentType==='application/json')&&typeof length==='number'&&Number.isSafeInteger(length)&&length>=0&&length<=1048576&&state==='ready');return Object.freeze({contentType,length,state});}));
  return Object.freeze({revision,to,cc,bcc,subject,body,noRecipients:seen.size===0,attachments});
}
export function isFixtureTicket(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value)&&value.length===36;}
export function displayLiteral(value:string):string{
  return value.replace(/[\\\p{Cf}\u2028\u2029]/gu,char=>char==='\\'?'\\\\':'\\u{'+char.codePointAt(0)!.toString(16).toUpperCase()+'}'+(char==='\u2028'||char==='\u2029'?'\n':''));
}
