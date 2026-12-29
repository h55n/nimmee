import type { AccountStatus,BrokerReply,DirectoryScope,HostDependencies,ObservedAccount,RefreshRequest,SelectRequest } from '../index.ts';
export const scope:DirectoryScope={workspaceId:'w1',hostId:'h1',installationId:'install1',actorId:'actor1',provider:'provider1',authorityRevision:1};
export const account=(id:string,status:AccountStatus='connected',overrides:Partial<ObservedAccount>={}):ObservedAccount=>
  ({id,label:'Synthetic '+id,accountRevision:1,statusRevision:1,status,...overrides});
export const accounts=[account('alpha'),account('beta'),account('pending','pending'),account('expired','expired'),account('offline','unavailable'),account('revoked','revoked'),account('unknown','unknown')];
export const snapshot=(revision=1,list=accounts,subject=scope)=>({scope:subject,revision,accounts:list});
export const refresh=(key='refresh1',expectedLocalRevision=0,expectedBrokerRevision=1):RefreshRequest=>({key,expectedLocalRevision,expectedBrokerRevision});
export const choose=(accountId='alpha',expectedLocalRevision=1,key='select1',expectedBrokerRevision=1,accountRevision=1,statusRevision=1):SelectRequest=>
  ({key,accountId,expectedLocalRevision,expectedBrokerRevision,accountRevision,statusRevision});
export function harness(limits?:HostDependencies['limits']){
 let reply:BrokerReply={status:'current',snapshot:snapshot()};
 let calls=0,onResolve:HostDependencies['resolve']|undefined;
 const deps:HostDependencies={limits,resolve(subject){calls++;return onResolve?onResolve(subject):reply;}};
 return {deps,get calls(){return calls;},get reply(){return reply;},set reply(value){reply=value;},
   onResolve(fn:HostDependencies['resolve']){onResolve=fn;}};
}
