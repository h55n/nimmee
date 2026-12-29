import type { BoundaryDependencies, CurrentToolBinding, ToolScope, TrustedInvocation } from '../index.ts';

export const bytes=(value:unknown):Uint8Array=>Buffer.from(JSON.stringify(value),'utf8');
export const raw=(value:string):Uint8Array=>Buffer.from(value,'utf8');
export const scope:ToolScope={workspaceId:'w1',memberId:'m1',agentId:'a1',hostId:'h1',serverId:'s1',grantRevision:1,manifestRevision:1};
export const input={type:'object',additionalProperties:false,properties:{
  query:{type:'string',minLength:1,maxLength:6},
  limit:{type:'integer',minimum:1,maximum:4},
  flags:{type:'array',items:{type:'boolean'},minItems:1,maxItems:2},
  options:{type:'object',additionalProperties:false,properties:{extra:{type:'null'}},required:['extra']},
},required:['query','limit','flags','options']};
export const output={type:'object',additionalProperties:false,properties:{count:{type:'integer',minimum:0},result:{type:'string',maxLength:10}},required:['count','result']};
export const args={query:'Hi 🌱',limit:2,flags:[true,false],options:{extra:null}};
export const request=bytes({name:'lookup.read',arguments:args});
export const success=bytes({content:[{type:'text',text:'unvalidated compatibility only'}],structuredContent:{count:2,result:'expected'}});
export function harness(){
  let selected:CurrentToolBinding|undefined={scope,tool:'lookup.read',transportId:'trusted1',authorization:'read-only',inputSchema:bytes(input),outputSchema:bytes(output)};
  let invocation:TrustedInvocation|undefined;
  let dispatches=0,resolves=0;
  let onResolve:((calls:number,binding:CurrentToolBinding|undefined)=>CurrentToolBinding|undefined)|undefined;
  let onTransport:((current:TrustedInvocation,signal:AbortSignal)=>Promise<Uint8Array>)|undefined;
  const deps:BoundaryDependencies={
    resolve(){resolves++;return onResolve?onResolve(resolves,selected):selected;},
    async transport(current,signal){dispatches++;invocation=current;return onTransport?onTransport(current,signal):success;},
  };
  return {deps,
    get selected(){return selected;},set selected(value){selected=value;},
    get dispatches(){return dispatches;},get resolves(){return resolves;},get invocation(){return invocation;},
    onResolve(fn:typeof onResolve){onResolve=fn;},onTransport(fn:typeof onTransport){onTransport=fn;},
  };
}
