import {createReview,deliveryLabel,outcomeLabel,type Scope,type ReadProjection,type ReviewState} from './model.ts';
const element=<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
function labelled(label:string){const section=element('section');section.setAttribute('aria-label',label);return section;}
export function mountRoutineResultReview(root:HTMLElement,initial:Scope,read:ReadProjection){
 const context=labelled('Routine scope');context.className='scope';
 const routine=labelled('Dedicated routine thread');routine.className='card';
 const heading=element('h2','Routine thread');heading.tabIndex=-1;
 const sub=element('p','The routine has its own session. Its output cannot choose another destination.');sub.className='muted';
 const control=element('button','Read routine result');control.type='button';control.className='primary';
 const stateText=element('p');stateText.setAttribute('role','status');stateText.className='status';
 const history=element('div');history.className='history';
 routine.append(heading,sub,control,stateText,history);
 const chat=labelled('Ordinary chat rehearsal');chat.className='card';
 const chatTitle=element('h2','Ordinary chat');chatTitle.tabIndex=-1;
 const chatHint=element('p','Separate local conversation rehearsal. No real message is sent.');chatHint.className='muted';
 const currentChat=element('p');currentChat.className='scope-tag';
 const switcher=element('button','View sibling conversation');switcher.type='button';
 const transcript=element('div');transcript.className='transcript';transcript.setAttribute('role','log');transcript.setAttribute('aria-label','Local example turns');
 const inputLabel=element('label','Example ordinary message');const input=element('textarea');input.id='ordinary-message';input.maxLength=160;input.rows=2;input.placeholder='Write a fictional message…';inputLabel.htmlFor=input.id;
 const send=element('button','Add local example turn');send.type='button';send.className='primary';
 const origin=element('div');origin.className='origin';origin.setAttribute('aria-label','Read-only origin envelope');
 chat.append(chatTitle,chatHint,currentChat,switcher,transcript,inputLabel,input,send,origin);
 root.replaceChildren(context,routine,chat);
 let shownOrigin=true,notes:string[]=[];
 function renderChat(state:ReviewState){
   currentChat.textContent='Selected conversation: '+(shownOrigin?state.scope.originConversation:'sibling-conversation');
   switcher.textContent=shownOrigin?'View sibling conversation':'View originating conversation';
   transcript.replaceChildren();
   const sample=element('p',shownOrigin?'Sample conversation is available.':'This sibling conversation has its own example turns.');sample.className='bubble';transcript.append(sample);
   for(const note of notes){const p=element('p',note);p.className='bubble user';transcript.append(p);}
   origin.replaceChildren();
   if(!shownOrigin||!state.snapshot?.outbox){origin.hidden=true;return;}
   origin.hidden=false;
   const marker=element('p','Reserved origin result · read-only preview');marker.className='badge';
   const summary=element('p',state.snapshot.outbox.summary);
   const identity=element('p','Reserved message ID: '+state.snapshot.outbox.messageId);identity.className='muted';
   const notice=element('p','No conversation message or delivery acknowledgment exists in this fixture.');notice.className='muted';
   origin.append(marker,summary,identity,notice);
 }
 function draw(state:ReviewState){
   const rows:readonly (readonly [string,string])[]=[
     ['Workspace',state.scope.workspace],['Task',state.scope.task],['Run',state.scope.run],['Routine conversation',state.scope.routineConversation],['Origin conversation',state.scope.originConversation],
   ];
   context.replaceChildren(element('h2','Selected routine'),...rows.map(([key,value])=>{const p=element('p');p.append(element('strong',key+': '),document.createTextNode(value));return p;}));
   const focused=document.activeElement===control;
   control.disabled=!state.online||state.status==='loading';
   control.textContent=state.status==='loading'?'Reading…':'Read routine result';
   if(focused&&control.disabled)heading.focus();
   const messages={idle:'Read the current synthetic projection explicitly.',loading:'Reading the selected routine…',ready:'Current synthetic projection read.',offline:'Disconnected. Result details hidden; reconnect and read explicitly.',unavailable:'Result unavailable or scope changed. Read again when ready.'};
   stateText.textContent=messages[state.status];
   history.replaceChildren();
   if(state.snapshot){const snapshot=state.snapshot;
     const outcome=element('h3',outcomeLabel(snapshot.outcome));const mode=element('p','Delivery mode: '+snapshot.mode);mode.className='muted';
     const log=element('p',snapshot.summary);const badge=element('p',deliveryLabel(snapshot));badge.className='badge';
     history.append(outcome,mode,log,badge);
   }
   renderChat(state);
 }
 const controller=createReview(initial,read,draw);
 control.addEventListener('click',()=>void controller.refresh());
 switcher.addEventListener('click',()=>{shownOrigin=!shownOrigin;notes=[];input.value='';renderChat(controller.current());});
 send.addEventListener('click',()=>{const value=input.value.trim();if(!value)return;notes=[...notes.slice(-4),value];input.value='';renderChat(controller.current());input.focus();});
 draw(controller.current());
 return {
   select:(scope:Scope)=>{shownOrigin=true;notes=[];input.value='';controller.select(scope);},
   connection:(online:boolean)=>controller.connect(online),
   refresh:()=>controller.refresh(),
 };
}
