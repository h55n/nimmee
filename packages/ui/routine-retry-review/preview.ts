import {mountRoutineRetryReview} from './view.ts';
const get=(id:string)=>{const element=document.getElementById(id);if(!element)throw Error('Fixture unavailable');return element;};
let sent=0,serial=0,hold=false,workspace='fixture-a';let release:(()=>void)|undefined;
const review=()=>({workspace,principal:'fixture-owner',run:'failed-run-'+serial,review:'review-'+serial,revision:'1',generation:'1',authorityEpoch:'1',warning:'duplicate-effects-v1',outcome:'failed',effects:'resolved',disposition:'eligible',expiresAt:Date.now()+60000});
const mount=mountRoutineRetryReview(get('root'),async command=>{sent++;get('sent').textContent=sent+' synthetic confirmations';get('sent').dataset.run=command.review.run;if(hold)await new Promise<void>(resolve=>release=resolve);return 'submitted';});
get('failed').addEventListener('click',()=>{serial++;mount.select(review());});
get('unknown').addEventListener('click',()=>mount.select({...review(),outcome:'unknown'}));
get('other').addEventListener('click',()=>{workspace=workspace==='fixture-a'?'fixture-b':'fixture-a';if(!serial)serial++;mount.select(review());});
get('another-run').addEventListener('click',()=>{serial++;mount.select(review());});get('offline').addEventListener('click',()=>mount.connection(false));get('online').addEventListener('click',()=>mount.connection(true));

get('hold').addEventListener('click',()=>{hold=true;});get('release').addEventListener('click',()=>{hold=false;release?.();release=undefined;});
