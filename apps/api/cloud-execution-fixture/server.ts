import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, isAbsolute, join } from 'node:path';
import { planCloudAttempt, type CloudAttempt, type CloudUsage } from '../cloud-admission/plan.ts';
import { PLANS } from '../../../packages/core/src/budget.ts';
import type { RouteRequest, RouteSnapshot } from '../../../packages/core/src/route-planner.ts';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/;
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}(?![\s\S])/;
const digest = /^[a-f0-9]{64}(?![\s\S])/;
const timeLimit = 253402300799999;
const validTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= timeLimit && !Object.is(v, -0);
const validRevision = (v: string) => /^[1-9][0-9]{0,18}(?![\s\S])/.test(v) && BigInt(v) <= 9223372036854775807n;
const sessionName = 'x-nimmee-fixture-session';
const requestHeaders = new Set(['host','origin',sessionName,'content-type','content-length','transfer-encoding','connection','accept','accept-language','accept-encoding','user-agent','sec-fetch-mode']);
const roles = { wake: 'queue_producer', claim: 'ledger_worker', admit: 'ledger_worker', retryClaim:'ledger_worker',retryAdmit:'ledger_worker',retryReconcile:'ledger_worker', reconcile: 'ledger_worker', history: 'history_reader',retryHistory:'history_reader' } as const;
type Operation = keyof typeof roles;
export type Scope = Readonly<{workspace:string;owner:string;routine:string;worker:string;epoch:string;revision:string;grantRevision:string;generation:string}>;
export type Grant = Scope & Readonly<{expiresAtMs:number;canWake:boolean;canAdmit:boolean;canRead:boolean;canReconcile:boolean}>;
export type Schedule = Readonly<{slotMs:number;followingMs:number|null;step:string;hold:string;request:string;intentDigest:string}>;
export type Refresh = Readonly<{usage:CloudUsage;request:RouteRequest;registry:RouteSnapshot}>;
export interface FixtureOptions {
  enrollment?:Readonly<{device:number;memberRevision:number;deviceRevision:number}>;
  psql:string;socketDirectory:string;scope:Scope;now:()=>number;grant:()=>Grant|undefined;
  schedule:()=>Schedule;refresh:(command:CloudAttempt,nowMs:number)=>Refresh|Promise<Refresh>;
}
const q = (s:string) => "'"+s.replaceAll("'","''")+"'";
const js = (v:unknown) => `convert_from(decode('${Buffer.from(JSON.stringify(v),'utf8').toString('hex')}','hex'),'UTF8')::jsonb`;
const ts = (v:number) => `${q(new Date(v).toISOString())}::timestamptz`;
const fields:readonly (keyof Scope)[]=['workspace','owner','routine','worker','epoch','revision','grantRevision','generation'];
const scopeValid = (s:Scope) => [s.workspace,s.owner,s.routine,s.worker].every(v=>typeof v==='string'&&uuid.test(v)) &&
  [s.epoch,s.revision,s.grantRevision].every(v=>typeof v==='string'&&validRevision(v)) && typeof s.generation==='string'&&identifier.test(s.generation);
function object(v:unknown):Record<string,unknown>|null { return v!==null && typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null; }
function exact(v:unknown,keys:string[]) { const o=object(v); return o&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))?o:null; }
function single(req:IncomingMessage,name:string) { const values=req.headersDistinct[name];return values?.length===1?values[0]:undefined; }
function send(res:ServerResponse,status:number,v:object) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer'});res.end(JSON.stringify(v));
}
class ServiceError extends Error { readonly status:number; readonly code:string; constructor(status:number,code:string){super(code);this.status=status;this.code=code;} }
const invalid=()=>new ServiceError(400,'invalid'),deny=()=>new ServiceError(403,'unavailable'),conflict=()=>new ServiceError(409,'conflict'),unavailable=()=>new ServiceError(503,'unavailable');
const conflictPattern=/ERROR:\s+(?:40001|22P02):|not_due|stale_delivery|delivery_scope|delivery_command_conflict|delivery_hold_conflict|scheduler_[a-z_]+|insufficient_funds|reconciliation_pending|history_unavailable|slot_conflict/;

async function privatePsql(psql:string,socketDirectory:string) {
  if (!isAbsolute(psql)||!isAbsolute(socketDirectory)) throw unavailable();
  const executable=await realpath(psql), socket=await realpath(socketDirectory);
  const dir=await lstat(socket), binary=await lstat(executable), endpoint=await lstat(join(socket,'.s.PGSQL.5432'));
  if (!binary.isFile()||!dir.isDirectory()||(dir.mode&0o777)!==0o700||process.getuid?.()!==dir.uid||!endpoint.isSocket()) throw unavailable();
  const env={PATH:dirname(executable)+':/usr/bin:/bin',HOME:socket,LANG:'C',LC_ALL:'C',PGHOST:socket,PGPORT:'5432',PGDATABASE:'postgres',PGUSER:'test_admin',PGCLIENTENCODING:'UTF8',PGCONNECT_TIMEOUT:'3'};
  const query=(statement:string,beforeCommit?:()=>void)=>new Promise<unknown>((resolve,reject)=>{
    const child=spawn(executable,['-X','-qAt','--no-password','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],{env,stdio:['pipe','pipe','pipe']});
    const out:Buffer[]=[],err:Buffer[]=[];let total=0,failed=false;let forceKill:ReturnType<typeof setTimeout>|undefined;
    const stop=()=>{if(!failed){failed=true;try{child.kill('SIGTERM');}catch{}forceKill=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},250);}};
    const cutoff=performance.now()+8000;
    const timer=setTimeout(stop,8_000);
    function collect(target:Buffer[],part:Buffer){if(failed)return;total+=part.length;if(total>262144){stop();return;}target.push(part);}
    const marker=beforeCommit?"nimmee_ready_"+randomBytes(16).toString("hex"):null;
    let decided=false,refused=false;
    child.stdout.on('data',(part:Buffer)=>{
      collect(out,part);
      if(!beforeCommit||!marker||failed||decided)return;
      const text=Buffer.concat(out).toString('utf8');
      if(!text.endsWith("\n"+marker+"\n"))return;
      decided=true;
      const payload=text.slice(0,-marker.length-2).trim();
      out.length=0;
      out.push(Buffer.from(payload));
      try{JSON.parse(payload);beforeCommit();if(performance.now()>=cutoff)refused=true;}
      catch{refused=true;}
      child.stdin.end(refused?'ROLLBACK;\n':'COMMIT;\n');
    });
    child.stderr.on('data',(part:Buffer)=>collect(err,part));
    child.stdin.on('error',stop);child.on('error',stop);
    child.on('close',code=>{clearTimeout(timer);if(forceKill)clearTimeout(forceKill);if(failed){reject(unavailable());return;}
      if(code!==0){
        const detail=Buffer.concat(err).toString('utf8');
        reject(detail.includes('fixture_authority_denied')?deny():conflictPattern.test(detail)?conflict():unavailable());
        return;
      }
      if(refused){reject(deny());return;}
      if(marker&&!decided){reject(unavailable());return;}
      try {resolve(JSON.parse(Buffer.concat(out).toString('utf8').trim()));}catch{reject(unavailable());}});
    if(marker)child.stdin.write(statement+"\nSELECT '"+marker+"';\n");
    else child.stdin.end(statement);
  });
  const proof=object(await query("SELECT jsonb_build_object('listen',current_setting('listen_addresses'),'permissions',current_setting('unix_socket_permissions'));"));
  if(proof?.listen!==''||proof.permissions!=='0700')throw unavailable();
  return query;
}

type LoginAttempt = Readonly<{
  login:ReturnType<typeof import('../managed-oidc/login.ts').createLogin>;
  binding:string;
  callback:URL;
}>;
type Delegation = Readonly<{
  issuer:string;externalSubject:string;linkRevision:number;delegationRevision:number;
  device:number;memberRevision:number;deviceRevision:number;expires:number;
}>;

export async function startDelegatedFixture(options:Omit<FixtureOptions,'enrollment'|'grant'>,device:number,attempt:LoginAttempt) {
  const input={...options,scope:Object.freeze({...options.scope})};
  const {scope}=input;
  if(!scopeValid(scope)||!Number.isSafeInteger(device)||device<1||device>2147483647)throw invalid();
  const {issuer,subject}=await attempt.login.finish(attempt.binding,attempt.callback);
  const query=await privatePsql(input.psql,input.socketDirectory);
  const now=input.now();
  if(!validTime(now))throw deny();
  const rows=await query(`BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY; SET LOCAL statement_timeout='4s';
    SELECT coalesce(jsonb_agg(mapped),'[]'::jsonb) FROM (
      SELECT l.revision AS "linkRevision",m.revision AS "memberRevision",d.revision AS "deviceRevision",
        g.revision AS "delegationRevision",g.expires_ms AS expires
      FROM fixture_access.identity_link l
      JOIN fixture_access.member m USING (subject)
      JOIN fixture_access.device d USING (workspace,subject)
      JOIN fixture_access.delegation g USING (workspace,subject,device)
      WHERE l.issuer=${q(issuer)} AND l.external_subject=${q(subject)} AND l.enabled
        AND m.workspace=${q(scope.workspace)} AND m.subject=${q(scope.owner)} AND m.enabled
        AND d.device=${device} AND d.active AND g.enabled AND g.issuer=l.issuer AND g.external_subject=l.external_subject AND g.link_revision=l.revision
        AND g.member_revision=m.revision AND g.device_revision=d.revision
        AND g.routine=${q(scope.routine)} AND g.worker=${q(scope.worker)}
        AND g.epoch=${scope.epoch} AND g.grant_revision=${scope.grantRevision} AND g.expires_ms>${now}
      LIMIT 2
    ) AS mapped; COMMIT;`);
  if(!Array.isArray(rows)||rows.length!==1)throw deny();
  const record=exact(rows[0],['linkRevision','memberRevision','deviceRevision','delegationRevision','expires']);
  if(!record||!Object.values(record).every(v=>validTime(v)&&v>0))throw deny();
  const {memberRevision,deviceRevision,linkRevision,delegationRevision,expires}=record as Record<string,number>;
  const enrollment={device,memberRevision,deviceRevision};
  const grant=()=>({...scope,expiresAtMs:expires,canWake:true,canAdmit:true,canRead:false,canReconcile:false});
  return openFixture({...input,enrollment,grant},{...enrollment,issuer,externalSubject:subject,linkRevision,delegationRevision,expires});
}

export function startCloudExecutionFixture(input:FixtureOptions) {
  return openFixture(input);
}

async function openFixture(input:FixtureOptions,delegation?:Delegation) {
  const scope=Object.freeze({...input.scope});if(!scopeValid(scope))throw invalid();
  const {now,grant,schedule,refresh}=input;
  const enrollment=input.enrollment;
  let guard:string|undefined;
  if(enrollment!==undefined){
    const {device,memberRevision,deviceRevision}=enrollment;
    if(![device,memberRevision,deviceRevision].every(n=>Number.isSafeInteger(n)&&n>0)||device>2147483647)throw invalid();
    guard=`SELECT fixture_access.require_enrollment(${q(scope.workspace)}::uuid,${q(scope.owner)}::uuid,${device},${memberRevision},${deviceRevision});`;
  }
  const query=await privatePsql(input.psql,input.socketDirectory);
  const session=randomBytes(32).toString('hex');let host='',origin='',opened=true,lose=false,lastClock=-1;
  let closing:Promise<void>|undefined;
  const cursors=new Map<string,{op:Operation;anchor:string;limit:number;expires:number}>();
  const authorize=(op:Operation)=>{
    if(!opened||!guard)throw deny();
    const t=now();
    if(!opened)throw deny();
    const g=grant(),expires=g?.expiresAtMs;
    const capability=op==='wake'?'canWake':roles[op]==='history_reader'?'canRead':op==='reconcile'||op==='retryReconcile'?'canReconcile':'canAdmit';
    if(!validTime(t)||t<lastClock)throw deny();lastClock=t;
    if(!g||!fields.every(k=>g[k]===scope[k])||g[capability]!==true||expires===undefined||!validTime(expires)||t>=expires||!opened)throw deny();
    return {t,expires};
  };
  const scopeWhere=`workspace=${q(scope.workspace)}::uuid AND id=${q(scope.routine)}::uuid AND owner_id=${q(scope.owner)}::uuid AND enabled AND authority_epoch=${scope.epoch} AND revision=${scope.revision} AND grant_revision=${scope.grantRevision}`;
  const source=`EXISTS(SELECT 1 FROM cloud_queue.routine WHERE ${scopeWhere})`;
  const occurrence=(run:string,generation?:number)=>`o.workspace=${q(scope.workspace)}::uuid AND o.routine_id=${q(scope.routine)}::uuid AND o.owner_id=${q(scope.owner)}::uuid AND o.authority_epoch=${scope.epoch} AND o.revision=${scope.revision} AND o.grant_revision=${scope.grantRevision} AND o.run_id=${q(run)}::uuid`+
    (generation===undefined?'':` AND o.worker=${q(scope.worker)}::uuid AND o.generation=${generation}`);
  const scoped=(expression:string)=>`(CASE WHEN ${source} THEN (${expression})::text ELSE 'invalid_scope' END)::jsonb`;
  function requestAuthority(op:Operation){
    let deadline=Number.POSITIVE_INFINITY;
    return ()=>{
      const {t,expires}=authorize(op);
      deadline=Math.min(deadline,expires);
      if(t>=deadline)throw deny();
      return {t,expires:deadline};
    };
  }
  type Check=ReturnType<typeof requestAuthority>;
  const transaction=async(current:Check,op:Operation,expression:string,maximum=0,retry?:{child:string;generation?:number;command?:CloudAttempt})=>{
    const {t}=current();
    if((op==='retryClaim'||op==='retryAdmit')&&(!retry||!delegation))throw deny();
    if(op==='retryReconcile'&&(!retry||delegation))throw deny();
    const retryGuard=op==='retryReconcile'&&retry?`SELECT fixture_result.require_child_recovery(
      ${q(scope.workspace)},${q(scope.owner)},${q(scope.routine)},${scope.epoch},${scope.revision},
      ${scope.grantRevision},${q(retry.child)});`:
      retry&&delegation?`SELECT fixture_result.guard_retry(${q(scope.workspace)},${q(scope.owner)},${q(scope.routine)},
      ${q(scope.worker)},${delegation.device},${q(retry.child)},${retry.generation??'NULL'},${t},${retry.command?js(retry.command):'NULL'});`:'';
    const delegated=delegation?`SELECT fixture_access.require_delegation(${js({
      ...delegation,subject:scope.owner,workspace:scope.workspace,routine:scope.routine,worker:scope.worker,
      epoch:scope.epoch,grantRevision:scope.grantRevision,nowMs:t,maximum
    })});`:'';
    function permitCommit(){
      const {expires}=current();
      const decision=now();
      if(!opened||!validTime(decision)||decision<lastClock||decision>=expires)throw deny();
      lastClock=decision;
    }
    const result=await query(`BEGIN ISOLATION LEVEL SERIALIZABLE${roles[op]==='history_reader'?' READ ONLY':''}; SET LOCAL statement_timeout='4s'; ${guard} ${delegated} ${retryGuard} SET LOCAL ROLE ${roles[op]}; SET LOCAL nimmee.workspace_id=${q(scope.workspace)}; SET LOCAL nimmee.owner_id=${q(scope.owner)}; SELECT ${expression}; ${roles[op]==="history_reader"?"COMMIT;":""}`,roles[op]==="history_reader"?undefined:permitCommit);
    current();return result;
  };
  async function command(current:Check,op:'admit'|'reconcile',run:string,generation?:number):Promise<CloudAttempt> {
    const result=exact(await transaction(current,op,scoped(`COALESCE((SELECT d.command FROM nimmee_billing.delivery_command d JOIN cloud_queue.occurrence o ON d.workspace_id=o.workspace AND d.job=o.run_id WHERE ${occurrence(run,generation)}),'null'::jsonb)`)),['workspace','run','step','attempt','hold','request','intentDigest']);
    if(!result||result.workspace!==scope.workspace||result.run!==run||result.attempt!==1||typeof result.hold!=='string'||!identifier.test(result.hold)||typeof result.step!=='string'||!identifier.test(result.step)||typeof result.request!=='string'||!identifier.test(result.request)||typeof result.intentDigest!=='string'||!digest.test(result.intentDigest))throw conflict();
    return Object.freeze(result as CloudAttempt);
  }
  const stateOf=(v:unknown)=>{const row=object(v);if(!row||typeof row.state!=='string'||!['held','unknown','settled','cancelled'].includes(row.state)||typeof row.dispatch!=='boolean')throw unavailable();return {state:row.state,dispatch:false};};
  async function operate(current:Check,op:Operation,body:Record<string,unknown>,res:ServerResponse) {
    const {t}=current();
    if(op==='wake'){
      if(!exact(body,[]))throw invalid();const s=schedule();
      if(!validTime(s.slotMs)||(s.followingMs!==null&&(!validTime(s.followingMs)||s.followingMs<=s.slotMs))||![s.step,s.hold,s.request].every(v=>typeof v==='string'&&identifier.test(v))||typeof s.intentDigest!=='string'||!digest.test(s.intentDigest)||s.slotMs>t)throw conflict();
      const run=await transaction(current,op,scoped(`to_jsonb(nimmee_billing.enqueue_delivery(${q(scope.routine)}::uuid,${scope.revision},${scope.epoch},${ts(s.slotMs)},${s.followingMs===null?'NULL':ts(s.followingMs)},${ts(t)},${q(s.step)},${q(s.hold)},${q(s.request)},${q(s.intentDigest)}))`));
      if(typeof run!=='string'||!uuid.test(run))throw unavailable();return send(res,200,{run});
    }
    if(op==='claim'){
      if(!exact(body,[]))throw invalid();
      const checked=`(CASE WHEN v='null'::jsonb OR (v->>'routine'=${q(scope.routine)} AND v->>'authorityEpoch'=${q(scope.epoch)} AND v->>'revision'=${q(scope.revision)} AND v->>'grantRevision'=${q(scope.grantRevision)}) THEN v::text ELSE 'foreign_claim' END)::jsonb FROM (SELECT ${scoped(`cloud_queue.claim_delivery(${q(scope.worker)}::uuid,${ts(t)})`)} AS v) AS claim`;
      const offer=await transaction(current,op,checked);if(offer===null)return send(res,200,{offer:null});
      const row=exact(offer,['run','generation','routine','due','authorityEpoch','revision','grantRevision','expires']);
      if(!row||typeof row.run!=='string'||!uuid.test(row.run)||typeof row.generation!=='number'||!Number.isInteger(row.generation)||row.generation<1||row.generation>5||row.routine!==scope.routine||row.authorityEpoch!==scope.epoch||row.revision!==scope.revision||row.grantRevision!==scope.grantRevision||typeof row.due!=='string'||typeof row.expires!=='string')throw unavailable();
      return send(res,200,{offer:row});
    }
    const receipt="current_setting('nimmee.retry')::jsonb";
    if(op==='retryClaim'){
      if(!exact(body,['child'])||typeof body.child!=='string'||!uuid.test(body.child))throw invalid();
      const generation=await transaction(current,op,scoped(`${receipt}->'generation'`),0,{child:body.child});
      if(typeof generation!=='number'||!Number.isInteger(generation)||generation<1||generation>5)throw unavailable();
      return send(res,200,{generation});
    }
    if(op==='admit'||op==='retryAdmit'){
      const key=op==='admit'?'run':'child',run=body[key];
      if(!exact(body,[key,'generation'])||typeof run!=='string'||!uuid.test(run)||typeof body.generation!=='number'||!Number.isInteger(body.generation)||body.generation<1||body.generation>5)throw invalid();
      const generation=body.generation,retry=op==='retryAdmit'?{child:run,generation}:undefined;
      const c=retry?await transaction(current,op,scoped(`${receipt}->'command'`),0,retry) as CloudAttempt:await command(current,'admit',run,generation);
      if(retry&&(!c||c.workspace!==scope.workspace||c.run!==run||c.hold!=='retry-'+run||c.request!==run||c.attempt!==1||!identifier.test(c.step)||!digest.test(c.intentDigest)))throw conflict();
      const prior=await transaction(current,op,scoped(`nimmee_billing.scheduled_status(${js(c)})`),0,retry);
      if(prior!==null){if(object(prior)?.dispatch!==false)throw unavailable();return send(res,200,stateOf(prior));}
      let timer:ReturnType<typeof setTimeout>|undefined;let observations:Refresh;
      try{const observedAt=current().t;observations=await Promise.race([Promise.resolve().then(()=>refresh(c,observedAt)),new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(unavailable()),4_000);})]);}
      finally{if(timer)clearTimeout(timer);}
      const at=current().t;
      const plan=planCloudAttempt(c,observations.usage,observations.request,observations.registry,at);
      if(plan.kind!=='estimate'||plan.binding.provider!=='synthetic')throw conflict();
      const args=`${js(c)},${js(plan)},${PLANS[observations.usage.plan].concurrentRuns},${ts(at)}`;
      const result=await transaction(current,op,scoped(retry?`nimmee_billing.schedule_synthetic(${args})`:
        `nimmee_billing.admit_delivery(${q(run)}::uuid,${q(scope.worker)}::uuid,${generation},${args})`),
        plan.maximumMicroUsd,retry?{...retry,command:c}:undefined);
      const row=object(result),state=stateOf(result);
      if(row?.dispatch===true){
        if(row.state!=='unknown'||row.workspace!==scope.workspace||row.model!==plan.binding.model||row.bindingRevision!==plan.binding.revision||
            [row.hold,row.run,row.step,row.attempt,row.route,row.revision,row.provider,row.account,row.maximum].some((v,i)=>v!==plan.reserve[i]))throw unavailable();
        if(lose){lose=false;res.destroy();return;}
      }
      return send(res,200,state);
    }
    if(op==='retryReconcile'){
      if(!exact(body,['child'])||typeof body.child!=='string'||!uuid.test(body.child))throw invalid();
      const hold='retry-'+body.child;
      const result=object(await transaction(current,op,scoped(
        `nimmee_billing.reconcile_bound(${q(hold)},${ts(t)})`),0,{child:body.child}));
      if(result?.id!==hold||typeof result.replay!=='boolean')throw unavailable();
      return send(res,200,{state:'settled',replay:result.replay});
    }
    if(op==='reconcile'){
      if(!exact(body,['run'])||typeof body.run!=='string'||!uuid.test(body.run))throw invalid();
      const c=await command(current,op,body.run),at=current().t;
      const matchingHold=`EXISTS(SELECT FROM nimmee_billing.usage_hold h JOIN cloud_queue.occurrence o ON o.workspace::text=h.workspace_id AND o.run_id::text=h.run_id WHERE ${occurrence(c.run)} AND o.accepted_at IS NOT NULL AND h.id=${q(c.hold)} AND h.step_id=${q(c.step)} AND h.attempt=1 AND h.provider_id='synthetic')`;
      const settlement=`(CASE WHEN ${matchingHold} THEN nimmee_billing.reconcile_bound(${q(c.hold)},${ts(at)})::text ELSE 'invalid_reconcile_scope' END)::jsonb`;
      const result=object(await transaction(current,op,scoped(settlement)));
      if(result?.id!==c.hold||typeof result.replay!=='boolean')throw unavailable();return send(res,200,{state:'settled',replay:result.replay});
    }
    if(!exact(body,['cursor','limit'])||typeof body.limit!=='number'||!Number.isInteger(body.limit)||body.limit<1||body.limit>50||body.cursor!==null&&(typeof body.cursor!=='string'||!digest.test(body.cursor)))throw invalid();
    const limit=body.limit,prior=typeof body.cursor==='string'?cursors.get(body.cursor):undefined;
    if(body.cursor!==null&&(!prior||prior.op!==op||prior.limit!==limit||prior.expires<=t))throw conflict();
    const data=exact(await transaction(current,op,scoped(op==='retryHistory'?`fixture_result.retry_history(${q(scope.routine)}::uuid,${scope.epoch},${scope.revision},${scope.grantRevision},${prior?q(prior.anchor)+'::uuid':'NULL'},${limit},${t})`:`nimmee_billing.run_history(${q(scope.routine)}::uuid,${scope.epoch},${prior?q(prior.anchor)+'::uuid':'NULL'},${limit},${ts(t)})`)),['rows','next']);
    if(!data||!Array.isArray(data.rows)||data.rows.length>limit||data.next!==null&&(typeof data.next!=='string'||!uuid.test(data.next)))throw unavailable();
    const rows=data.rows.map(raw=>{
      if(op==='retryHistory'){
        const row=exact(raw,['child','parent','status']);
        if(!row||typeof row.child!=='string'||!uuid.test(row.child)||typeof row.parent!=='string'||!uuid.test(row.parent)||
          row.parent===row.child||typeof row.status!=='string'||!['waiting','leased','reconciling','settled','unavailable'].includes(row.status))throw unavailable();
        return row;
      }
      const row=exact(raw,['run','status','due']);if(!row||typeof row.run!=='string'||!uuid.test(row.run)||typeof row.due!=='string'||typeof row.status!=='string'||!['unavailable','leased','review','queued','settled','reconciling'].includes(row.status))throw unavailable();return row;});
    const fresh=current();
    if(prior&&(prior.expires<=fresh.t||cursors.get(body.cursor as string)!==prior))throw conflict();
    let next:string|null=null;
    if(typeof data.next==='string'){
      if(rows.length!==limit||rows.at(-1)?.[op==='retryHistory'?'child':'run']!==data.next)throw unavailable();
      next=randomBytes(32).toString('hex');while(cursors.size>=128)cursors.delete(cursors.keys().next().value!);
      cursors.set(next,{op,anchor:data.next,limit,expires:Math.min(fresh.expires,fresh.t+30_000)});
    }
    return send(res,200,{rows,next});
  }
  async function handle(req:IncomingMessage,res:ServerResponse){
    const supplied=single(req,sessionName);
    if(!supplied||!digest.test(supplied)||!timingSafeEqual(Buffer.from(session,'hex'),Buffer.from(supplied,'hex'))||single(req,'host')!==host||single(req,'origin')!==origin)throw deny();
    const name=req.url?.startsWith('/fixture/')?req.url.slice(9):'';
    if(req.method!=='POST'||!Object.hasOwn(roles,name))throw new ServiceError(404,'unavailable');const op=name as Operation;
    const current=requestAuthority(op);
    current();
    if(req.rawHeaders.length>48||Object.keys(req.headersDistinct).some(h=>!requestHeaders.has(h))||single(req,'content-type')!=='application/json; charset=utf-8')throw invalid();
    const len=single(req,'content-length');if(req.headersDistinct['content-length']&&(len===undefined||! /^(?:0|[1-9][0-9]{0,8})$/.test(len)))throw invalid();
    if(req.headersDistinct['transfer-encoding']&&(len!==undefined||single(req,'transfer-encoding')!=='chunked'))throw invalid();
    if(len!==undefined&&Number(len)>4096)throw new ServiceError(413,'invalid');
    const chunks:Buffer[]=[];let bytes=0;
    for await(const chunk of req.iterator({destroyOnReturn:false})){const part=chunk as Buffer;bytes+=part.length;if(bytes>4096)throw new ServiceError(413,'invalid');chunks.push(part);}
    if(!req.complete||req.rawTrailers.length||!bytes)throw invalid();current();
    let body:Record<string,unknown>|null;
    try{const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks,bytes));body=object(JSON.parse(text));if(!body||JSON.stringify(body)!==text)throw invalid();}catch{throw invalid();}
    await operate(current,op,body,res);
  }
  const inFlight=new Set<Promise<void>>();
  const server=createServer({requestTimeout:5_000,headersTimeout:5_000,keepAliveTimeout:500,connectionsCheckingInterval:500,maxHeaderSize:8192},(req,res)=>{
    const task=handle(req,res).catch(error=>{if(!res.headersSent&&!res.destroyed){res.setHeader('Connection','close');req.resume();const e=error instanceof ServiceError?error:unavailable();send(res,e.status,{code:e.code});}});
    inFlight.add(task);void task.finally(()=>inFlight.delete(task));
  });
  server.maxHeadersCount=0;server.setTimeout(15_000,socket=>socket.destroy());
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
  const address=server.address();if(!address||typeof address==='string'){server.close();throw unavailable();}host=`127.0.0.1:${address.port}`;origin=`http://${host}`;
  return {url:origin,session,loseNextAdmissionResponse(){lose=true;},close(){opened=false;cursors.clear();return closing??=new Promise<void>((resolve,reject)=>{server.close(error=>{if(error){reject(error);return;}void Promise.allSettled(inFlight).then(()=>resolve());});server.closeAllConnections();});}};
}
