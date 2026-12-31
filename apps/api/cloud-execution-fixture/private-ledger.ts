import assert from 'node:assert/strict';
import type {Scope} from './server.ts';
import {spawnSync} from 'node:child_process';
import {statSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
const A='aaaaaaaa-0000-4000-8000-000000000101',B='aaaaaaaa-0000-4000-8000-000000000102';
const ownerA='aaaaaaaa-0000-4000-8000-000000000111',ownerB='aaaaaaaa-0000-4000-8000-000000000112',ownerC='aaaaaaaa-0000-4000-8000-000000000113';
const routineA='aaaaaaaa-0000-4000-8000-000000000121',routineB='aaaaaaaa-0000-4000-8000-000000000122',routineC='aaaaaaaa-0000-4000-8000-000000000123';
const worker='aaaaaaaa-0000-4000-8000-000000000131';
const scopeA:Scope={workspace:A,owner:ownerA,routine:routineA,worker,epoch:'1',revision:'1',grantRevision:'1',generation:'fixture-grant-a'};
const scopeB:Scope={...scopeA,workspace:B,owner:ownerB,routine:routineB,generation:'fixture-grant-b'};
const scopeC:Scope={...scopeA,owner:ownerC,routine:routineC,generation:'fixture-grant-c'};
const socketDirectory=process.env.PGHOST??'',dir=process.env.PG_BINDIR??'';
if(process.env.NIMMEE_DISPOSABLE!=='cloud-execution-fixture'||!isAbsolute(socketDirectory)||!isAbsolute(dir)||!statSync(socketDirectory).isDirectory()||(statSync(socketDirectory).mode&0o777)!==0o700)throw new Error('Private disposable PostgreSQL harness only');
const psql=join(dir,'psql');
const dbEnv={PATH:dir,HOME:process.env.HOME??socketDirectory,LANG:'C',LC_ALL:'C',PGHOST:socketDirectory,PGPORT:'5432',PGDATABASE:'postgres',PGUSER:'test_admin',PGCLIENTENCODING:'UTF8'};
function query(sql:string,error?:string):string{
  const out=spawnSync(psql,['-X','-qAt','-v','ON_ERROR_STOP=1'],{input:sql,encoding:'utf8',timeout:12000,env:dbEnv});
  if(error!==undefined){assert.notEqual(out.status,0);assert.match(out.stderr,new RegExp(error));}
  else assert.equal(out.status,0,'Private PostgreSQL statement failed');
  return out.stdout.trim();
}
const tx=(workspace:string,sql:string,role='ledger_worker')=>`BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL ROLE ${role}; SET LOCAL nimmee.workspace_id='${workspace}'; SET LOCAL statement_timeout='6s'; ${sql}; COMMIT;`;
function data(workspace:string){
  return JSON.parse(query(`SELECT json_build_object(
    'occurrences',(SELECT count(*) FROM cloud_queue.occurrence WHERE workspace='${workspace}'),
    'accepted',(SELECT count(*) FROM cloud_queue.occurrence WHERE workspace='${workspace}' AND accepted_at IS NOT NULL),
    'commands',(SELECT count(*) FROM nimmee_billing.delivery_command WHERE workspace_id='${workspace}'),
    'holds',(SELECT count(*) FROM nimmee_billing.usage_hold WHERE workspace_id='${workspace}'),
    'unknown',(SELECT count(*) FROM nimmee_billing.usage_hold WHERE workspace_id='${workspace}' AND state='unknown'),
    'outbox',(SELECT count(*) FROM nimmee_billing.dispatch_outbox WHERE workspace_id='${workspace}'),
    'receipts',(SELECT count(*) FROM nimmee_billing.charge_binding WHERE workspace_id='${workspace}'),
    'settlements',(SELECT count(*) FROM nimmee_billing.settlement WHERE workspace_id='${workspace}'),
    'weekUsed',(SELECT included_used FROM nimmee_billing.allowance WHERE workspace_id='${workspace}' AND id='w2'),
    'weekHeld',(SELECT included_held FROM nimmee_billing.allowance WHERE workspace_id='${workspace}' AND id='w2'),
    'monthUsed',(SELECT included_used FROM nimmee_billing.allowance WHERE workspace_id='${workspace}' AND id='m2'),
    'monthHeld',(SELECT included_held FROM nimmee_billing.allowance WHERE workspace_id='${workspace}' AND id='m2'),
    'prepaid',(SELECT prepaid_balance FROM nimmee_billing.wallet WHERE workspace_id='${workspace}'),
    'prepaidHeld',(SELECT prepaid_held FROM nimmee_billing.wallet WHERE workspace_id='${workspace}'));`));
}

export {A,B,ownerA,ownerB,ownerC,routineA,routineB,routineC,worker,scopeA,scopeB,scopeC,socketDirectory,psql,dbEnv,query,tx,data};
