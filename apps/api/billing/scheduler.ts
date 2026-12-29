import {planCloudAttempt, type CloudAttempt, type CloudUsage} from '../cloud-admission/plan.ts';
import {PLANS} from '../../../packages/core/src/budget.ts';
import type {RouteRequest,RouteSnapshot} from '../../../packages/core/src/route-planner.ts';

type Estimate=Extract<ReturnType<typeof planCloudAttempt>,{kind:'estimate'}>;
type Replay={dispatch:false;state:'unknown'|'settled'|'cancelled'|'held'};
type Ticket={dispatch:true;state:'unknown';workspace:string;hold:string;run:string;step:string;
  attempt:number;model:string;bindingRevision:string;provider:string;account:string;route:string;revision:string;maximum:string};
type Authority={usage:CloudUsage;request:RouteRequest;registry:RouteSnapshot;now:number;due:number};
export interface Scheduler {
  lookup(command:CloudAttempt):Promise<Replay|null>;
  refresh(command:CloudAttempt):Promise<Authority|null>;
  commit(command:CloudAttempt,estimate:Estimate,slots:number):Promise<Replay|Ticket>;
  executeSynthetic(ticket:Ticket):Promise<void>;
  recoverOne(workspace:string):Promise<boolean>;
}

export class SerializationAbort extends Error {}

export async function runScheduled(input:CloudAttempt,ports:Scheduler) {
  const command=Object.freeze({...input});
  for (let i=0;i<3;i++) {
    let result:Ticket|Replay;
    try {
      const prior=await ports.lookup(command);
      if (prior) return prior.state;
      const current=await ports.refresh(command);
      if (!current) return 'denied';
      const {usage,request,registry,now,due}=current;
      if (!Number.isSafeInteger(due)||due<0||due>now) return 'not_due';
      const plan=planCloudAttempt(command,usage,request,registry,now);
      if (plan.kind==='blocked') return plan.reason;
      if (plan.binding.provider!=='synthetic') return 'disabled';
      result=await ports.commit(command,plan,PLANS[usage.plan].concurrentRuns);
      if (!result.dispatch) return result.state;
      if (result.workspace!==command.workspace||result.state!=='unknown'||
          result.model!==plan.binding.model||result.bindingRevision!==plan.binding.revision||
          [result.hold,result.run,result.step,result.attempt,result.route,result.revision,
            result.provider,result.account,result.maximum].some((v,index)=>v!==plan.reserve[index])) return 'unknown';
    } catch (error) {
      if (error instanceof SerializationAbort && i<2) continue;
      throw error;
    }
    try {
      await ports.executeSynthetic(result);
    } catch {
      return 'unknown';
    }
    return 'awaiting_receipt';
  }
  throw new SerializationAbort();
}

export async function recoverScheduled(workspace:string,ports:Pick<Scheduler,'recoverOne'>) {
  let settled=0;
  for (let attempts=0;attempts<16;attempts++) {
    try {
      if (!await ports.recoverOne(workspace)) break;
      settled++;
    } catch (error) {
      if (!(error instanceof SerializationAbort)) throw error;
    }
  }
  return settled;
}
