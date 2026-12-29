import {types} from 'node:util';
import {SkillRegistry,type Pin,type SkillDocument,type SkillScope} from '../skill-registry/registry.ts';

export type SkillPinInspectionBinding=Readonly<SkillScope&{agent:string;skill:string;registryRef:string;selectionRevision:string}>;
type Phase='before-pin-read'|'before-version-read'|'before-recheck'|'before-version-recheck'|'before-disclosure';
export type SkillPinInspectionRequest=Readonly<{binding:SkillPinInspectionBinding;phase:Phase;pin:Pin|null}>;
export type CurrentSkillPinInspectionAuthority=Readonly<SkillPinInspectionRequest&{registry:SkillRegistry;selected:boolean;inspect:boolean;readPin:boolean;readVersion:boolean|null}>;
export type SkillPinInspection=Readonly<{kind:'private-skill-pin-inspection';agent:string;skill:string;pin:Pin;document:SkillDocument}>;
export class SkillPinInspectionUnavailable extends Error {
  readonly code='unavailable';
  constructor(){super('Skill pin inspection unavailable');this.name='SkillPinInspectionUnavailable';}
}
const bindingKeys=['workspace','member','authorityRevision','agent','skill','registryRef','selectionRevision'] as const;
const proofKeys=['binding','phase','pin','registry','selected','inspect','readPin','readVersion'] as const;
const readPin=SkillRegistry.prototype.readPin,readVersion=SkillRegistry.prototype.readVersion;
const deny=():never=>{throw new SkillPinInspectionUnavailable();};
function reviewedRegistry(value:unknown):value is SkillRegistry{
  return value!==null&&typeof value==='object'&&!types.isProxy(value)&&Object.getPrototypeOf(value)===SkillRegistry.prototype&&
    !Object.hasOwn(value,'readPin')&&!Object.hasOwn(value,'readVersion')&&
    Object.getOwnPropertyDescriptor(SkillRegistry.prototype,'readPin')?.value===readPin&&Object.getOwnPropertyDescriptor(SkillRegistry.prototype,'readVersion')?.value===readVersion;
}
function data(value:unknown,keys:readonly string[]):Record<string,unknown>{
  if(value===null||typeof value!=='object'||types.isProxy(value)||Array.isArray(value))return deny();
  const proto=Object.getPrototypeOf(value);if(proto!==Object.prototype&&proto!==null)return deny();
  const descriptors=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(descriptors).length!==keys.length||!keys.every(k=>Object.hasOwn(descriptors,k)&&Object.hasOwn(descriptors[k],'value')&&descriptors[k].enumerable))return deny();
  return Object.fromEntries(keys.map(k=>[k,descriptors[k].value]));
}
const scalar=(v:unknown):v is string=>typeof v==='string'&&v.length<=512&&Array.from(v).length>0&&Array.from(v).length<=256&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v);
const revision=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<Number.MAX_SAFE_INTEGER;
const digest=(v:unknown):v is string=>typeof v==='string'&&v.length===64&&!/[^0-9a-f]/.test(v);
function bindingOf(value:unknown):SkillPinInspectionBinding{
  const b=data(value,bindingKeys);
  if(!scalar(b.workspace)||!scalar(b.member)||!revision(b.authorityRevision)||!scalar(b.agent)||!scalar(b.skill)||!scalar(b.registryRef)||!scalar(b.selectionRevision))return deny();
  return Object.freeze({workspace:b.workspace,member:b.member,authorityRevision:b.authorityRevision,agent:b.agent,skill:b.skill,registryRef:b.registryRef,selectionRevision:b.selectionRevision});
}
function pinOf(value:unknown):Pin{
  const p=data(value,['revision','digest','enabled']);
  if(!revision(p.revision)||!digest(p.digest)||typeof p.enabled!=='boolean')return deny();
  return Object.freeze({revision:p.revision,digest:p.digest,enabled:p.enabled});
}
const samePin=(a:Pin,b:Pin)=>a.revision===b.revision&&a.digest===b.digest&&a.enabled===b.enabled;
function boundedText(v:unknown,max:number,newlines:boolean):v is string{
  return typeof v==='string'&&v.length>0&&v.length<=max&&Buffer.byteLength(v,'utf8')<=max&&!(newlines?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u:/[\u0000-\u001f\u007f\uD800-\uDFFF]/u).test(v);
}
function toolsOf(value:unknown):readonly string[]{
  if(value===null||typeof value!=='object'||types.isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype)return deny();
  const descriptors=Object.getOwnPropertyDescriptors(value as object),length=descriptors.length?.value;
  if(typeof length!=='number'||!Number.isSafeInteger(length)||length<0||length>32||Reflect.ownKeys(descriptors).length!==length+1)return deny();
  const tools:string[]=[];
  for(let i=0;i<length;i++){
    const d=descriptors[String(i)],v=d?.value;
    if(!d||!Object.hasOwn(d,'value')||!d.enumerable||typeof v!=='string'||v.length<1||v.length>96||/[^a-zA-Z0-9_.:-]/.test(v)||(i>0&&tools[i-1]>=v))return deny();
    tools.push(v);
  }
  return Object.freeze(tools);
}
function documentOf(value:unknown):SkillDocument{
  const d=data(value,['title','markdown','declaredTools']);
  if(!boundedText(d.title,512,false)||!boundedText(d.markdown,65536,true))return deny();
  return Object.freeze({title:d.title,markdown:d.markdown,declaredTools:toolsOf(d.declaredTools)});
}
const sameDocument=(a:SkillDocument,b:SkillDocument)=>a.title===b.title&&a.markdown===b.markdown&&a.declaredTools.length===b.declaredTools.length&&a.declaredTools.every((tool,i)=>tool===b.declaredTools[i]);

export function inspectPinnedSkill(registry:SkillRegistry,input:unknown,authorize:(request:SkillPinInspectionRequest)=>unknown):SkillPinInspection{
  try{
    if(!reviewedRegistry(registry)||typeof authorize!=='function'||types.isProxy(authorize))return deny();
    const b=bindingOf(input),scope=Object.freeze({workspace:b.workspace,member:b.member,authorityRevision:b.authorityRevision});
    function fence(phase:Phase,pin:Pin|null){
      const p=data(authorize(Object.freeze({binding:b,phase,pin})),proofKeys);
      const current=bindingOf(p.binding);
      if(!reviewedRegistry(registry)||!bindingKeys.every(k=>current[k]===b[k])||p.registry!==registry||p.phase!==phase||p.selected!==true||p.inspect!==true||p.readPin!==true||p.readVersion!==(pin===null?null:true))return deny();
      if(pin===null?p.pin!==null:!samePin(pin,pinOf(p.pin)))return deny();
    }
    fence('before-pin-read',null);
    const pin=pinOf(readPin.call(registry,scope,b.skill,b.agent));
    fence('before-version-read',pin);
    const document=documentOf(readVersion.call(registry,scope,b.skill,pin.digest));
    fence('before-recheck',pin);
    if(!samePin(pin,pinOf(readPin.call(registry,scope,b.skill,b.agent))))return deny();
    fence('before-version-recheck',pin);
    if(!sameDocument(document,documentOf(readVersion.call(registry,scope,b.skill,pin.digest))))return deny();
    if(!reviewedRegistry(registry)||!samePin(pin,pinOf(readPin.call(registry,scope,b.skill,b.agent))))return deny();
    fence('before-disclosure',pin);
    return Object.freeze({kind:'private-skill-pin-inspection',agent:b.agent,skill:b.skill,pin,document});
  }catch{return deny();}
}
