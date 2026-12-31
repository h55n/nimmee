import {retryHistory,type Scope,type Status,type Request} from './model.ts';
const byId=(id:string)=>{const e=document.getElementById(id);if(!e)throw Error('Fixture element unavailable');return e};
const append=<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement,tag:K,text?:string)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;parent.append(e);return e;};
const uuid=(n:number)=>'00000000-0000-0000-0000-'+n.toString(16).padStart(12,'0');
let actor=1,workspace=2,task=3,revision=1;
const makeScope=():Scope=>Object.freeze({actor:uuid(actor),workspace:uuid(workspace),task:uuid(task),authorityEpoch:'1',revision:String(revision),grantRevision:'1'});
let requests=0,hold=false,malformed=false,deny=false;
const pending:Array<()=>void>=[];
const continuations=new Map<string,{scope:string;offset:number}>();
const statusLabels:Record<Status,{title:string;description:string}>={
 waiting:{title:'Waiting',description:'The child is recorded and waiting.'},
 leased:{title:'Leased',description:'The projection reports an active lease.'},
 reconciling:{title:'Reconciling',description:'The outcome is unresolved. This is not a receipt.'},
 settled:{title:'Settled',description:'Settlement is reported by the projection; task completion is not implied.'},
 unavailable:{title:'Unavailable',description:'The projection cannot establish a usable state.'}
};
const key=(request:Request)=>JSON.stringify(request.scope);
const vm=retryHistory(async request=>{
 requests++;byId('count').textContent=requests+' local read requests';
 const capturedHold=hold;hold=false;
 const capturedMalformed=malformed;malformed=false;
 const capturedDeny=deny;deny=false;
 const currentKey=key(request);
 let offset=0;
 if(request.cursor!==null){const cursor=continuations.get(request.cursor);if(!cursor||cursor.scope!==currentKey)throw Error('Unavailable');offset=cursor.offset;}
 const scopeBase=Number.parseInt(request.scope.actor.slice(-12),16)*1_000_000+Number.parseInt(request.scope.workspace.slice(-12),16)*100_000+Number.parseInt(request.scope.task.slice(-12),16)*1000+Number(request.scope.revision)*100;
 const sample:Status[]=['reconciling','waiting','leased','settled','unavailable'];
 const rows=sample.slice(offset,offset+request.limit).map((status,i)=>({child:uuid(scopeBase+50-offset-i),parent:uuid(scopeBase+10-offset-i),status}));
 let next:string|null=null;
 if(offset+rows.length<sample.length){next=requests.toString(16).padStart(64,'0');while(continuations.size>=64){const first=continuations.keys().next().value;if(first!==undefined)continuations.delete(first);else break;}continuations.set(next,{scope:currentKey,offset:offset+rows.length});}
 if(capturedHold)await new Promise<void>(resolve=>pending.push(resolve));
 if(capturedDeny)throw Error('Unavailable');
 return capturedMalformed?{rows:[...rows,{...rows[0]}],next}: {rows,next};
},3);
const refresh=byId('refresh') as HTMLButtonElement,more=byId('more') as HTMLButtonElement,context=byId('context'),history=byId('history'),status=byId('status'),title=byId('panel-title');
function update(){
 const current=vm.read();
 context.replaceChildren();history.replaceChildren();
 refresh.disabled=!current.scope||!current.online;
 more.hidden=!current.hasMore;more.disabled=!current.hasMore;
 if(current.scope&&current.online){
  const dl=append(context,'dl');dl.className='scope';dl.setAttribute('aria-label','Exact selected scope');
  for(const [label,value] of [['Actor',current.scope.actor],['Workspace',current.scope.workspace],['Routine',current.scope.task],['Authority epoch / routine revision / grant revision',[current.scope.authorityEpoch,current.scope.revision,current.scope.grantRevision].join(' / ')]]){append(dl,'dt',label);append(dl,'dd',value);}
 }
 status.textContent=current.mode==='offline'?'Offline. Prior history is hidden. Reconnect and explicitly refresh.':
 current.mode==='unselected'?'Select a scope to read its history.':current.mode==='ready'?'Refresh to read this scope. Nothing is loaded.':
 current.mode==='loading'?'Reading selected synthetic history…':current.mode==='appending'?'Reading more entries in this pass…':
 current.mode==='error'?'History unavailable. Prior entries were cleared. Refresh to start a new read.':
 current.mode==='bounded'?'Local display bound reached. Refresh starts a new pass.':
 current.rows.length===0?'No retry children returned in this pass.':current.rows.length+' loaded '+(current.rows.length===1?'record':'records')+(current.hasMore?' · More available':' · End of this pass');
 if(current.rows.length){
   const list=append(history,'ol');list.className='entries';list.setAttribute('aria-label','Retry children returned by projection');
   for(const row of current.rows){
    const li=append(list,'li');li.className='entry';
    const top=append(li,'div');top.className='entry-head';
    append(top,'h3','Child run');const badge=append(top,'span',statusLabels[row.status].title);badge.className='chip '+row.status;
    const dl=append(li,'dl');dl.className='linkage';
    for(const [label,value] of [['Child ID',row.child],['Parent ID',row.parent]]){append(dl,'dt',label);append(dl,'dd',value);}
    append(li,'p',statusLabels[row.status].description).className='entry-note';
   }
 }
}
function read(which:'refresh'|'more'){
 const active=document.activeElement;
 const promise=which==='refresh'?vm.refresh():vm.loadMore();update();
 if(which==='more'&&active===more)title.focus();
 void promise.then(applied=>{if(applied)update()});
}
function select(){vm.select(makeScope());update();}
refresh.addEventListener('click',()=>read('refresh'));more.addEventListener('click',()=>read('more'));
byId('actor').addEventListener('click',()=>{actor=actor===1?4:1;select()});
byId('workspace').addEventListener('click',()=>{workspace=workspace===2?5:2;select()});
byId('task').addEventListener('click',()=>{task=task===3?6:3;select()});
byId('revision').addEventListener('click',()=>{revision++;select()});
byId('disconnect').addEventListener('click',()=>{vm.setOnline(false);update()});
byId('reconnect').addEventListener('click',()=>{vm.setOnline(true);update()});
byId('hold').addEventListener('click',()=>{hold=true});
byId('release').addEventListener('click',()=>{for(const release of pending.splice(0))release()});
byId('malformed').addEventListener('click',()=>{malformed=true});
byId('deny').addEventListener('click',()=>{deny=true});
select();
