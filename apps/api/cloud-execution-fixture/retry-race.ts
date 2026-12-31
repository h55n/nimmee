import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {dbEnv,psql,query} from './private-ledger.ts';

const childId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function writer(){
  const process=spawn(psql,['-X','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],{env:dbEnv});
  let stdout='',stderr='',closed=false;
  process.stdout.setEncoding('utf8').on('data',(chunk:string)=>{stdout+=chunk;});
  process.stderr.setEncoding('utf8').on('data',(chunk:string)=>{stderr+=chunk;});
  process.on('error',()=>{});
  process.stdin.on('error',()=>{});
  const timeout=setTimeout(()=>process.kill('SIGKILL'),12000);
  const result=new Promise<{status:number|null;stdout:string;stderr:string}>(resolve=>{
    process.once('close',status=>{
      closed=true;
      clearTimeout(timeout);
      resolve({status,stdout:stdout.trim(),stderr});
    });
  });
  return {process,result,closed:()=>closed,lines:()=>stdout.split(/\r?\n/).slice(0,-1)};
}

async function waitFor<T>(observe:()=>T|undefined, message:string):Promise<T>{
  const deadline=performance.now()+4000;
  do{
    const value=observe();
    if(value!==undefined)return value;
    await delay(20);
  }while(performance.now()<deadline);
  throw new Error(message);
}

export async function raceRetry(sql:string):Promise<string>{
  const transaction=sql.replace(/\bCOMMIT;\s*$/i,'');
  assert.notEqual(transaction,sql,'Retry fixture requires an explicit final commit');
  const first=writer(),second=writer();
  try{
    const identify='SELECT pg_backend_pid();\n';
    first.process.stdin.write(identify+transaction+'\n');
    const {firstPid,child}=await waitFor(()=>{
      assert.ok(!first.closed(),'First retry writer closed before returning its child');
      const [firstPid,child]=first.lines();
      if(!firstPid||!child)return;
      assert.match(firstPid,/^[1-9]\d*$/);
      assert.match(child,childId);
      return {firstPid,child};
    },'First retry writer did not return its uncommitted child');

    second.process.stdin.end(identify+sql+'\n');
    const secondPid=await waitFor(()=>{
      assert.ok(!first.closed()&&!second.closed(),'Retry writer closed before lock observation');
      const [secondPid]=second.lines();
      if(!secondPid)return;
      assert.match(secondPid,/^[1-9]\d*$/);
      assert.notEqual(firstPid,secondPid);
      if(query(`SELECT ${firstPid} = ANY(pg_blocking_pids(${secondPid}));`)==='t')return secondPid;
    },'Second retry writer did not block on the uncommitted first writer');

    first.process.stdin.end('COMMIT;\n');
    const [committed,concurrent]=await Promise.all([first.result,second.result]);
    assert.equal(committed.status,0,'First retry writer failed to commit');
    assert.deepEqual(committed.stdout.split(/\r?\n/),[firstPid,child]);
    if(concurrent.status===3){
      assert.match(concurrent.stderr,/^ERROR:\s+40001:/m,'Expected a serialization failure from the second retry writer');
      assert.equal(concurrent.stdout,secondPid);
      assert.equal(query(sql),child);
    }else{
      assert.equal(concurrent.status,0,'Second retry writer failed');
      assert.deepEqual(concurrent.stdout.split(/\r?\n/),[secondPid,child]);
    }
    return child;
  }finally{
    if(!first.closed())first.process.kill('SIGKILL');
    if(!second.closed())second.process.kill('SIGKILL');
    await Promise.all([first.result,second.result]);
  }
}
