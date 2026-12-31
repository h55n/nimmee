import {mountRoutineResultReview} from './view.ts';
import type {Scope,Mode,Outcome} from './model.ts';
const get=(id:string)=>{const e=document.getElementById(id);if(!e)throw Error('Fixture unavailable');return e;};
let scope:Scope={workspace:'sample-workspace-a',principal:'sample-owner',task:'sample-task-1',run:'sample-run-1',routineConversation:'routine-thread-1',originConversation:'origin-chat-1'};
let mode:Mode='full',outcome:Outcome='succeeded',summary='The synthetic review finished. Three example records were checked.',conflict=false,contradict=false,hold=false,reads=0;
let pending:(()=>void)[]=[];let serial=2;
function projection(s:Scope){
 const envelope={scope:s,messageId:contradict?'contradictory-id':'reserved-'+s.run,outcome,summary};
 const outbox=(mode==='full'&&outcome==='succeeded')||(mode!=='change-only'&&outcome==='failed')?[envelope,conflict?{...envelope,messageId:'conflicting-id'}:envelope]:[];
 return {scope:s,mode,outcome,summary,outbox};
}
const view=mountRoutineResultReview(get('root'),scope,async s=>{const captured=projection(s);get('reads').textContent=(++reads)+' synthetic reads';if(hold)await new Promise<void>(resolve=>pending.push(resolve));return captured;});
function select(m:Mode,o:Outcome,text:string){mode=m;outcome=o;summary=text;conflict=false;contradict=false;scope={...scope,run:'sample-run-'+(++serial)};view.select(scope);}
get('full').addEventListener('click',()=>select('full','succeeded','The synthetic review finished. Three example records were checked.'));
get('quiet').addEventListener('click',()=>select('silent-success','succeeded','The synthetic review finished successfully and stayed quiet.'));
get('failed').addEventListener('click',()=>select('silent-success','failed','The synthetic review could not finish. No further action was taken.'));
get('change').addEventListener('click',()=>select('change-only','succeeded','The synthetic outcome was recorded; comparison is not available.'));
get('unknown').addEventListener('click',()=>select('full','reconciling','The result is unresolved. Wait for independently verified evidence.'));
get('waiting').addEventListener('click',()=>select('full','waiting','The dedicated routine is waiting for a result.'));
function flip(key:keyof Scope,a:string,b:string){scope={...scope,[key]:scope[key]===a?b:a};view.select(scope);}
get('switch').addEventListener('click',()=>flip('workspace','sample-workspace-a','sample-workspace-b'));
get('task').addEventListener('click',()=>flip('task','sample-task-1','sample-task-2'));
get('run').addEventListener('click',()=>{scope={...scope,run:'sample-run-'+(++serial)};view.select(scope);});
get('origin').addEventListener('click',()=>flip('originConversation','origin-chat-1','origin-chat-2'));
get('collision').addEventListener('click',()=>{scope={...scope,originConversation:'sibling-conversation'};view.select(scope);});
get('disconnect').addEventListener('click',()=>view.connection(false));
get('reconnect').addEventListener('click',()=>view.connection(true));
get('hold').addEventListener('click',()=>{hold=true;});
get('release').addEventListener('click',()=>{hold=false;const awaiting=pending;pending=[];awaiting.forEach(resolve=>resolve());});
get('conflict').addEventListener('click',()=>{select('full','succeeded','The synthetic review finished. Three example records were checked.');conflict=true;});
get('contradict').addEventListener('click',()=>{contradict=true;});
