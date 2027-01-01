import { createHash } from 'node:crypto';
import { types } from 'node:util';

const opaque=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/u;
const hex=/^[a-f0-9]{64}$/u;
const references=['agent','model','condition','approval','output'] as const;
const labels=['next','yes','no','allow','deny'] as const;
const maxNodes=48,maxEdges=96,maxDepth=24;

export type ReferenceKind=(typeof references)[number];
type Label=(typeof labels)[number];
type Entry=Readonly<{id:string;kind:'entry'}>;
export type Reference=Readonly<{kind:ReferenceKind;refId:string}>;
type Node=Entry | Readonly<{id:string}&Reference>;
type Link=Readonly<{from:string;label:Label;to:string}>;
export type Graph=Readonly<{nodes:readonly Node[];edges:readonly Link[]}>;
export type Scope=Readonly<{workspaceId:string;ownerId:string;authorizationRevision:string;policyRevision:string}>;
type Key=Readonly<{workflowId:string;key:string}>;
export type Request=(Key&Readonly<{kind:'create';expected:null;graph:Graph}>) |
  (Key&Readonly<{kind:'edit';expected:number;graph:Graph}>) |
  (Key&Readonly<{kind:'undo';expected:number;fromRevision:number}>);
export type Attestation=Readonly<{id:string;digest:string}>;

export const digest=(value:unknown):string=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function id(value:unknown):string{
  if(typeof value!=='string' || !opaque.test(value))throw new TypeError('invalid_workflow_id');
  return value;
}

export function hash(value:unknown):string{
  if(typeof value!=='string' || !hex.test(value))throw new TypeError('invalid_workflow_digest');
  return value;
}

export function whole(value:unknown,min:number,max=Number.MAX_SAFE_INTEGER):number{
  if(typeof value!=='number' || !Number.isSafeInteger(value) || value<min || value>max)
    throw new TypeError('invalid_workflow_integer');
  return value;
}

function record(value:unknown):Record<string,unknown>{
  if(!value || typeof value!=='object' || types.isProxy(value) || Array.isArray(value))
    throw new TypeError('invalid_workflow_record');
  const p=Object.getPrototypeOf(value);
  if(p!==Object.prototype && p!==null)throw new TypeError('invalid_workflow_record');
  return value as Record<string,unknown>;
}

function exact(value:Record<string,unknown>,...keys:string[]):void{
  if(Reflect.ownKeys(value).length!==keys.length || keys.some(k=>!Object.hasOwn(value,k) ||
    !Object.hasOwn(Object.getOwnPropertyDescriptor(value,k)??{},'value')))
    throw new TypeError('invalid_workflow_fields');
}

function list(value:unknown,min:number,max:number):unknown[]{
  if(types.isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value)!==Array.prototype)
    throw new TypeError('invalid_workflow_size');
  const length=value.length;
  if(length<min || length>max || Reflect.ownKeys(value).length!==length+1)
    throw new TypeError('invalid_workflow_size');
  const items:unknown[]=[];
  for(let i=0;i<length;i++){
    const item=Object.getOwnPropertyDescriptor(value,String(i));
    if(!item || !Object.hasOwn(item,'value'))throw new TypeError('invalid_workflow_list');
    items.push(item.value);
  }
  return items;
}

function oneOf<const T extends string>(value:unknown,options:readonly T[]):T{
  const found=options.find(x=>x===value);
  if(found===undefined)throw new TypeError('invalid_workflow_choice');
  return found;
}

function node(value:unknown):Node{
  const r=record(value);
  if(Object.getOwnPropertyDescriptor(r,'kind')?.value==='entry'){
    exact(r,'id','kind');return Object.freeze({id:id(r.id),kind:'entry'});
  }
  exact(r,'id','kind','refId');
  return Object.freeze({id:id(r.id),kind:oneOf(r.kind,references),refId:id(r.refId)});
}

function link(value:unknown):Link{
  const r=record(value);exact(r,'from','label','to');
  return Object.freeze({from:id(r.from),label:oneOf(r.label,labels),to:id(r.to)});
}

const compare=(a:string,b:string):number=>a<b?-1:a>b?1:0;

export function graph(value:unknown):Graph{
  const r=record(value);exact(r,'nodes','edges');
  const nodes=list(r.nodes,2,maxNodes).map(node).sort((a,b)=>compare(a.id,b.id));
  const edges=list(r.edges,1,maxEdges).map(link)
    .sort((a,b)=>compare(a.from,b.from)||compare(a.label,b.label)||compare(a.to,b.to));
  const index=new Map(nodes.map(n=>[n.id,n]));
  const entries=nodes.filter(n=>n.kind==='entry');
  if(index.size!==nodes.length || entries.length!==1)throw new Error('invalid_workflow_nodes');
  const entry=entries[0].id,next=new Map<string,Map<Label,string>>();
  nodes.forEach(n=>next.set(n.id,new Map()));
  for(const edge of edges){
    const successors=next.get(edge.from);
    if(!successors || !index.has(edge.to) || edge.to===entry || successors.has(edge.label))
      throw new Error('invalid_workflow_edge');
    successors.set(edge.label,edge.to);
  }
  for(const {id,kind} of nodes){
    const successors=next.get(id)!;
    const expected:readonly Label[]=kind==='output'?[]:kind==='condition'?['yes','no']:
      kind==='approval'?['allow','deny']:['next'];
    if(successors.size!==expected.length || expected.some(x=>!successors.has(x)) ||
      new Set(successors.values()).size!==successors.size)throw new Error('invalid_workflow_branches');
  }
  const open=new Set<string>(),depths=new Map<string,number>();
  function visit(id:string):number{
    if(open.has(id))throw new Error('workflow_cycle');
    const cached=depths.get(id);
    if(cached!==undefined)return cached;
    open.add(id);
    let depth=1;
    for(const child of next.get(id)!.values())depth=Math.max(depth,1+visit(child));
    open.delete(id);
    if(depth>maxDepth)throw new Error('workflow_too_deep');
    depths.set(id,depth);
    return depth;
  }
  visit(entry);
  if(depths.size!==nodes.length)throw new Error('workflow_unreachable');
  return Object.freeze({nodes:Object.freeze(nodes),edges:Object.freeze(edges)});
}

export function scope(value:unknown):Scope{
  const r=record(value);exact(r,'workspaceId','ownerId','authorizationRevision','policyRevision');
  return Object.freeze({workspaceId:id(r.workspaceId),ownerId:id(r.ownerId),
    authorizationRevision:id(r.authorizationRevision),policyRevision:id(r.policyRevision)});
}

export function command(value:unknown):Request{
  const r=record(value),kind=oneOf(Object.getOwnPropertyDescriptor(r,'kind')?.value,['create','edit','undo']);
  exact(r,'kind','workflowId','key','expected',kind==='undo'?'fromRevision':'graph');
  const shared={workflowId:id(r.workflowId),key:id(r.key)};
  if(kind==='create'){
    if(r.expected!==null)throw new TypeError('invalid_workflow_precondition');
    return Object.freeze({...shared,kind,expected:null,graph:graph(r.graph)});
  }
  const expected=whole(r.expected,1);
  if(kind==='edit')return Object.freeze({...shared,kind,expected,graph:graph(r.graph)});
  return Object.freeze({...shared,kind,expected,fromRevision:whole(r.fromRevision,1,expected-1)});
}

export function attestation(value:unknown):Attestation{
  const r=record(value);exact(r,'id','digest');
  return Object.freeze({id:id(r.id),digest:hash(r.digest)});
}
