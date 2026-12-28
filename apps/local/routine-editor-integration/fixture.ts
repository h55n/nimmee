import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {RoutineScheduler,type Authority,type Broker} from '../routine-scheduler/index.ts';
import {startFixture} from './server.ts';
import {parseSpec,utc,type Spec} from './shape.ts';
export const owner:Authority=Object.freeze({workspaceId:'fixture-workspace-private',subjectId:'fixture-owner-private',revision:1,role:'owner'});
export const foreign:Authority=Object.freeze({...owner,subjectId:'foreign-owner-private'});
export const selectedId='fixture-routine-private',foreignId='foreign-routine-private';
export const initial= parseSpec({rule:{kind:'weekly',isoWeekday:1,time:'09:00'},timeZone:'UTC',missed:{kind:'skip'}});
export const interval= parseSpec({rule:{kind:'interval',anchorUtc:'2024-03-03T07:30:00.000Z',everySeconds:3600},timeZone:'UTC',missed:{kind:'catch-up',graceSeconds:7200,limit:3}});
const same=(a:Authority,b:Authority)=>a.workspaceId===b.workspaceId&&a.subjectId===b.subjectId&&a.revision===b.revision&&a.role===b.role;
export function createFixture(){
  const directory=mkdtempSync(join(tmpdir(),'nimmee-routine-editor-')),path=join(directory,'schedule.sqlite');let now=Date.parse('2024-03-03T07:29:00.000Z'),allowed=true;
  const clock=()=>now,authorize:Broker=s=>allowed&&(same(s,owner)||same(s,foreign));
  const open=()=>new RoutineScheduler(path,{authorize,clock});const seed=open();try{seed.save(owner,selectedId,null,initial,true);const other:Spec=parseSpec({rule:{kind:'annual',month:12,day:25,time:'10:00'},timeZone:'UTC',missed:{kind:'skip'}});seed.save(foreign,foreignId,null,other,false);}finally{seed.close();}
  return {directory,path,clock,authorize,open,setAllowed(value:boolean){allowed=value;},setNow(value:string){now=Date.parse(utc(value));},start(port=0,session?:string){return startFixture({path,scope:owner,routineId:selectedId,authorize,clock,port,session});},evidence(){const db=new DatabaseSync(path,{readOnly:true});try{return {routine:db.prepare('SELECT * FROM routine WHERE id=?').get(selectedId),foreign:db.prepare('SELECT * FROM routine WHERE id=?').get(foreignId),revisions:db.prepare('SELECT * FROM revision WHERE routine=? ORDER BY number').all(selectedId),foreignRevisions:db.prepare('SELECT * FROM revision WHERE routine=? ORDER BY number').all(foreignId),clocks:db.prepare('SELECT * FROM workspace_clock ORDER BY workspace').all(),occurrences:db.prepare('SELECT * FROM occurrence ORDER BY number').all(),outbox:db.prepare('SELECT * FROM outbox ORDER BY number').all()};}finally{db.close();}}};
}
