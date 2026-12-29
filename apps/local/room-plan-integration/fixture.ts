import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {RoomRouting,type Broker} from '../room-routing/index.ts';
import type {Scope,Envelope,Candidate} from '../room-routing/policy.ts';
import {startFixture} from './server.ts';
export const owner:Scope=Object.freeze({workspaceId:'fixture-workspace-private',hostId:'fixture-host-private',actorId:'fixture-operator-private',authorizationRevision:'3',policyRevision:'9'});
export const roomId='fixture-room-private',messageId='fixture-message-private';
export const agents=Object.freeze({a:'private-agent-a',b:'private-agent-b',c:'private-agent-c',hidden:'private-agent-hidden'});
const member=(id:string,patch:Partial<Candidate>={}):Candidate=>Object.freeze({id,member:true,allowed:true,capable:true,available:true,budgetAllowed:true,...patch});
function immutable(value:Envelope):Envelope{return Object.freeze({...value,mentions:Object.freeze([...value.mentions]),roster:Object.freeze(value.roster.map(x=>Object.freeze({...x}))),hints:Object.freeze(value.hints.map(x=>Object.freeze({...x})))});}
const baseline=immutable({...owner,roomId,messageId,requesterId:'fixture-requester-private',messageRevision:'1',membershipRevision:'3',routingRevision:'4',mode:'lead',leadId:agents.a,fallbackToLead:true,maxRecipients:4,minimumConfidence:750,mentions:[],roster:[member(agents.c),member(agents.a),member(agents.b),member(agents.hidden,{allowed:false})],hints:[]});
const same=(a:Scope,b:Scope)=>a.workspaceId===b.workspaceId&&a.hostId===b.hostId&&a.actorId===b.actorId&&a.authorizationRevision===b.authorizationRevision&&a.policyRevision===b.policyRevision;
const labels=new Map<string,string>([[agents.a,'Agent A'],[agents.b,'Agent B'],[agents.c,'Agent <C>'],[agents.hidden,'Hidden synthetic agent']]);
export function createFixture(){
  const directory=mkdtempSync(join(tmpdir(),'nimmee-room-plan-')),path=join(directory,'routing.sqlite');let current=baseline,inspectAllowed=true,planAllowed=true,planCalls=0,drift:Partial<Envelope>|null=null,revokeInspect=false;
  function change(patch:Partial<Envelope>){current=immutable({...current,...patch,routingRevision:String(BigInt(current.routingRevision)+1n)});}
  const broker:Broker={accepted(s,r,m,operation){if(!same(s,owner)||r!==roomId||m!==messageId||operation==='inspect'&&!inspectAllowed||operation==='plan'&&!planAllowed)return null;if(operation==='plan'){planCalls++;if(planCalls===2){if(drift){const changed=drift;drift=null;change(changed);}if(revokeInspect){revokeInspect=false;inspectAllowed=false;}}}return current;}};
  const open=()=>new RoomRouting(path,broker);const initial=open();initial.close();
  const foreign:Scope=Object.freeze({...owner,workspaceId:'foreign-workspace-private',actorId:'foreign-operator-private'}),foreignRoom='foreign-room-private',foreignMessage='foreign-message-private',other=immutable({...baseline,...foreign,roomId:foreignRoom,messageId:foreignMessage,requesterId:'foreign-requester-private'});
  const seed=new RoomRouting(path,{accepted:(s,r,m)=>same(s,foreign)&&r===foreignRoom&&m===foreignMessage?other:null});try{seed.plan(foreign,{roomId:foreignRoom,messageId:foreignMessage,expectedRevision:null,key:'foreign-fixture-seed'});}finally{seed.close();}
  return {path,directory,broker,open,change,setInspectAllowed(value:boolean){inspectAllowed=value;},setPlanAllowed(value:boolean){planAllowed=value;},driftAtNativePlan(patch:Partial<Envelope>){planCalls=0;drift=patch;},revokeInspectAtNativePlan(){planCalls=0;revokeInspect=true;},start(port=0,session?:string){return startFixture({path,scope:owner,roomId,messageId,broker,labelFor:agentId=>labels.get(agentId),port,session});},evidence(){const db=new DatabaseSync(path,{readOnly:true});try{return {heads:db.prepare('SELECT * FROM route_head WHERE workspace=? AND room=? AND message=?').all(owner.workspaceId,roomId,messageId),versions:db.prepare('SELECT * FROM route_version WHERE workspace=? AND room=? AND message=? ORDER BY v').all(owner.workspaceId,roomId,messageId),receipts:db.prepare('SELECT * FROM receipt WHERE workspace=? AND room=? AND message=? ORDER BY key').all(owner.workspaceId,roomId,messageId),foreignHeads:db.prepare('SELECT * FROM route_head WHERE workspace<>? OR room<>? OR message<>? ORDER BY workspace,room,message').all(owner.workspaceId,roomId,messageId),foreignVersions:db.prepare('SELECT * FROM route_version WHERE workspace<>? OR room<>? OR message<>? ORDER BY workspace,room,message,v').all(owner.workspaceId,roomId,messageId),foreignReceipts:db.prepare('SELECT * FROM receipt WHERE workspace<>? OR room<>? OR message<>? ORDER BY workspace,room,message,key').all(owner.workspaceId,roomId,messageId)};}finally{db.close();}}};
}
