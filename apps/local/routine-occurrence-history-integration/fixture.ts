import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RoutineScheduler, type Authority, type RoutineSpec } from '../routine-scheduler/index.ts';

const owner: Authority = Object.freeze({workspaceId:'private-fixture-workspace',subjectId:'private-fixture-owner',revision:1,role:'owner'});
const host: Authority = Object.freeze({...owner,subjectId:'private-fixture-scheduler',role:'scheduler'});
const routine='private-selected-routine', foreign='private-foreign-routine';
const intruder: Authority = Object.freeze({...owner,subjectId:'private-other-owner'});
const base=Date.parse('2026-12-01T00:00:00.000Z');
const spec=(zone:string,everySeconds:number,missed:RoutineSpec['missed']):RoutineSpec=>({
  rule:{kind:'interval',anchorUtc:new Date(base).toISOString(),everySeconds},timeZone:zone,missed
});
const equal=(a:Authority,b:Authority)=>a.workspaceId===b.workspaceId&&a.subjectId===b.subjectId&&a.revision===b.revision&&a.role===b.role;

export function seedHistory() {
  const dir=mkdtempSync(join(tmpdir(),'nimmee-routine-history-')),file=join(dir,'routine.sqlite');
  let time=base, allowed=true, revokeAtRead=false, revokeAfter=0, closed=false, clockReads=0;
  const initial=new RoutineScheduler(file,{authorize:s=>[owner,host,intruder].some(x=>equal(s,x)),clock:()=>time});
  try {
    initial.save(owner,routine,null,spec('UTC',60,{kind:'latest',graceSeconds:120}),true);
    time=base+60_000;initial.tick(host,routine);
    time=base+165_000;initial.tick(host,routine);
    time=base+330_000;initial.tick(host,routine);
    initial.save(owner,routine,1,spec('Europe/Paris',120,{kind:'skip'}),true);
    time=base+360_000;initial.tick(host,routine);
    time=base+520_000;initial.tick(host,routine);
    initial.save(intruder,foreign,null,spec('UTC',60,{kind:'skip'}),true);
    time=base+600_000;initial.tick(host,foreign);
  } finally {initial.close();}
  const reopen=()=>new RoutineScheduler(file,{authorize:s=>{
    if(revokeAtRead){revokeAtRead=false;allowed=false;}
    const authorized=allowed&&equal(s,owner);
    if(authorized&&revokeAfter>0&&--revokeAfter===0)allowed=false;
    return authorized;
  },clock:()=>{clockReads++;throw Error('read must not sample scheduler clock');}});
  let service=reopen();
  return {
    owner,routine,foreign,file,get service(){return service;},allowed:()=>allowed,
    revoke(){allowed=false;},revokeAtNextNativeRead(){revokeAtRead=true;},
    revokeAfterNativeChecks(count:number){revokeAfter=count;},
    reopen(){service.close();service=reopen();},
    clockReads:()=>clockReads,
    snapshot(){const db=new DatabaseSync(file,{readOnly:true});
      try{return ['routine','revision','occurrence','outbox','workspace_clock'].map(name=>
        db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all());}
      finally{db.close();}},
    close(){if(!closed){closed=true;service.close();rmSync(dir,{recursive:true,force:true});}},
  };
}
