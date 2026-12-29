import {admit, calendarMonthWindow, MICRO_USD_PER_CREDIT, PLANS, weeklyWindow, type Plan} from '../../../packages/core/src/budget.ts';
import {selectRoute, type RouteRequest, type RouteSnapshot} from '../../../packages/core/src/route-planner.ts';

type Period = Readonly<{
  startMs:number; endMs:number; limit:number; used:number; held:number;
}>;
export type CloudUsage = Readonly<{
  workspace:string; plan:Plan; expires:number; activeRuns:number; cloudAgents:number;
  week:Period; month:Period;
  wallet:Readonly<{consent:boolean; balance:number; held:number; monthCap:number; monthUsed:number; monthHeld:number}>;
}>;
export type CloudAttempt = Readonly<{
  workspace:string; run:string; step:string; attempt:number; hold:string; request:string; intentDigest:string;
}>;

const id = (value:unknown) => typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(value);
const ledgerId = (v:unknown) => typeof v==='string' && v.length>0 && v.length<=512 &&
  !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(v) && Array.from(v).length<=256;
function amount(value:number) {
  if (!Number.isSafeInteger(value) || value<0) throw new RangeError('Invalid count');
  return value;
}
function remaining(limit:number, used:number, held:number) {
  return Math.max(0,amount(limit)-amount(used)-amount(held));
}
function current(period:Period, now:number, expected?:{startMs:number;endMs:number}) {
  if (amount(period.startMs)>now || now>=amount(period.endMs)) return false;
  return !expected || period.startMs===expected.startMs && period.endMs===expected.endMs;
}
const blocked = (reason:'invalid'|'scope'|'expired'|'capacity'|'budget'|'route'|'device') =>
  Object.freeze({kind:'blocked' as const,reason});

export function planCloudAttempt(command:CloudAttempt, usage:CloudUsage, request:RouteRequest, registry:RouteSnapshot, now:number) {
  try {
    amount(now);
    if (![command.workspace,command.request].every(id) || ![command.run,command.step,command.hold].every(ledgerId) ||
        amount(command.attempt)<1 || command.attempt>2147483647 || typeof usage.plan!=='string' ||
        !Object.hasOwn(PLANS,usage.plan)) return blocked('invalid');
    if (command.workspace!==usage.workspace || command.workspace!==request.workspace ||
        command.workspace!==registry.workspace || command.request!==request.request ||
        command.intentDigest!==request.intentDigest) return blocked('scope');

    const {week,month,wallet}=usage;
    if (now>=amount(usage.expires) || !current(week,now,weeklyWindow(now)) ||
        !current(month,now,usage.plan==='free'?calendarMonthWindow(now):undefined)) return blocked('expired');
    const plan=PLANS[usage.plan];
    if (amount(usage.activeRuns)>=plan.concurrentRuns || amount(usage.cloudAgents)<1 ||
        usage.cloudAgents>plan.cloudAgents) return blocked('capacity');
    if (typeof wallet.consent!=='boolean' || wallet.monthHeld>wallet.held) return blocked('invalid');

    const weeklyLimit=plan.weeklyCredits*MICRO_USD_PER_CREDIT;
    const monthlyLimit=plan.monthlyCredits*MICRO_USD_PER_CREDIT;
    const weekly=remaining(Math.min(weeklyLimit,amount(week.limit)),week.used,week.held);
    const monthly=remaining(Math.min(monthlyLimit,amount(month.limit)),month.used,month.held);
    const prepaidBalance=remaining(wallet.balance,0,wallet.held);
    const prepaidRoom=remaining(wallet.monthCap,wallet.monthUsed,wallet.monthHeld);
    const included=Math.min(weekly,monthly);
    const extra=wallet.consent?Math.min(prepaidBalance,prepaidRoom):0;
    const ceiling=Math.min(amount(request.costCeilingMicroUsd),Number.MAX_SAFE_INTEGER,
      included+Math.min(extra,Number.MAX_SAFE_INTEGER-included));
    const original=selectRoute(request,registry,now);
    if (original.kind!=='selected') return blocked('route');
    if (registry.routes.some(route=>route.location!=='cloud'||route.billing!=='metered')) return blocked('device');
    const route=original.maximumMicroUsd<=ceiling?original:
      selectRoute({...request,costCeilingMicroUsd:ceiling},registry,now);
    if (route.kind!=='selected') return blocked('budget');
    const selected=registry.routes.find(row=>row.binding.route===route.binding.route);
    if (!selected?.quote || !selected.measurement) return blocked('route');
    const allocation=admit({
      plan:usage.plan,weeklyUsed:weeklyLimit-weekly,monthlyUsed:monthlyLimit-monthly,
      overage:{consent:wallet.consent,monthlyCap:prepaidRoom,monthlyUsed:0,prepaidBalance}
    },route.maximumMicroUsd);
    if (!allocation.allowed) return blocked('budget');

    const binding=Object.freeze({...route.binding});
    const reserve=Object.freeze([command.hold,command.run,command.step,command.attempt,binding.route,
      route.priceRevision,binding.provider,binding.account,String(route.maximumMicroUsd)] as const);
    return Object.freeze({
      kind:'estimate' as const,estimatedAt:now,workspace:command.workspace,request:command.request,intentDigest:command.intentDigest,
      binding,registryRevision:route.registryRevision,reason:route.reason,reserve,
      maximumMicroUsd:route.maximumMicroUsd,includedMicroUsd:allocation.included,prepaidMicroUsd:allocation.prepaid,
      expires:Math.min(usage.expires,week.endMs,month.endMs,registry.expires,selected.quote.expires,selected.measurement.expires)
    });
  } catch {
    return blocked('invalid');
  }
}

type Estimate = Extract<ReturnType<typeof planCloudAttempt>,{kind:'estimate'}>;

export function recheckCloudEstimate(previous:Estimate, command:CloudAttempt, usage:CloudUsage,
  request:RouteRequest, registry:RouteSnapshot, now:number) {
  if (!Number.isSafeInteger(now) || now<previous.estimatedAt || now>=previous.expires) return blocked('expired');
  const current=planCloudAttempt(command,usage,request,registry,now);
  if (current.kind==='blocked') return current;
  if (previous.workspace!==current.workspace || previous.request!==current.request ||
      previous.intentDigest!==current.intentDigest || previous.registryRevision!==current.registryRevision ||
      previous.binding.revision!==current.binding.revision || previous.binding.model!==current.binding.model ||
      previous.includedMicroUsd!==current.includedMicroUsd || previous.prepaidMicroUsd!==current.prepaidMicroUsd ||
      current.reserve.some((value,index)=>value!==previous.reserve[index])) return blocked('scope');
  return current;
}
