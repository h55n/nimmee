import type {Profile} from '../agent-profiles/spec.ts';
export type {Profile};
export const BODY_LIMIT=98_304;
export const avatars=['initials','spark','leaf','sun','moon','stone'] as const;
export const backdrops=['plain','dawn','graphite','linen'] as const;
export const notifications=['all','mentions','off'] as const;
function need(value:unknown):asserts value{if(!value)throw new Error('Invalid profile observation');}
function exact(value:unknown,keys:readonly string[]):Record<string,unknown>{
  need(value!==null&&typeof value==='object'&&!Array.isArray(value));const prototype=Object.getPrototypeOf(value);need(prototype===Object.prototype||prototype===null);
  const fields=Object.getOwnPropertyDescriptors(value);need(Reflect.ownKeys(fields).length===keys.length);
  return Object.fromEntries(keys.map(key=>{const entry=fields[key];need(Object.hasOwn(fields,key)&&entry?.enumerable&&Object.hasOwn(entry,'value'));return [key,entry.value];}));
}
function text(value:unknown,max:number,empty:boolean,multi:boolean):string{
  need(typeof value==='string'&&value.length<=2*max&&Array.from(value).length<=max&&(empty||value.trim()!=='')&&!(multi?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u:/[\u0000-\u001f\u007f\uD800-\uDFFF]/u).test(value));return value;
}
function choice<T extends string>(value:unknown,values:readonly T[]):T{const found=values.find(entry=>entry===value);need(found!==undefined);return found;}
const profileKeys=['name','job','instructions','avatar','color','backdrop','notifications'] as const;
export function parseProfile(raw:unknown):Profile{
  const v=exact(raw,profileKeys);const color=v.color;need(typeof color==='string'&&/^#[0-9a-fA-F]{6}(?![\s\S])/u.test(color));
  return Object.freeze({name:text(v.name,80,false,false),job:text(v.job,160,false,false),instructions:text(v.instructions,16384,true,true),avatar:choice(v.avatar,avatars),color:color.toLowerCase(),backdrop:choice(v.backdrop,backdrops),notifications:choice(v.notifications,notifications)});
}
function canonicalProfile(raw:unknown):Profile{const v=exact(raw,profileKeys),parsed=parseProfile(v);need(v.color===parsed.color);return parsed;}
export function ticket(value:unknown):value is string{return typeof value==='string'&&value.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);}
function checkedTicket(value:unknown):string{need(ticket(value));return value;}
export function parseTicket(raw:unknown):string{return checkedTicket(exact(raw,['ticket']).ticket);}
export type PendingView=Readonly<{ticket:string;profile:Profile}>;
export type ApprovalView=Readonly<{ticket:string;approved:boolean}>;
export type SavedView=Readonly<{ticket:string;revision:1;profile:Profile}>;
export type CommitView=Readonly<SavedView&{replay:boolean}>;
export function parsePending(raw:unknown):PendingView{const v=exact(raw,['ticket','profile']);return Object.freeze({ticket:checkedTicket(v.ticket),profile:canonicalProfile(v.profile)});}
export function parseApproval(raw:unknown):ApprovalView{const v=exact(raw,['ticket','approved']);need(typeof v.approved==='boolean');return Object.freeze({ticket:checkedTicket(v.ticket),approved:v.approved});}
export function parseSaved(raw:unknown):SavedView{const v=exact(raw,['ticket','revision','profile']);need(v.revision===1);return Object.freeze({ticket:checkedTicket(v.ticket),revision:1,profile:canonicalProfile(v.profile)});}
export function parseCommit(raw:unknown):CommitView{const v=exact(raw,['ticket','revision','profile','replay']);need(typeof v.replay==='boolean');return Object.freeze({...parseSaved({ticket:v.ticket,revision:v.revision,profile:v.profile}),replay:v.replay});}
export function parseCancelled(raw:unknown):boolean{const v=exact(raw,['cancelled']);need(v.cancelled===true);return true;}
export function sameProfile(a:Profile,b:Profile):boolean{return profileKeys.every(key=>a[key]===b[key]);}
