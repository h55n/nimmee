import {createRetryGate,type Confirm} from './model.ts';
let sequence=0;
export function mountRoutineRetryReview(host:HTMLElement,send:(command:Confirm)=>Promise<unknown>,now:()=>number=Date.now){
  const gate=createRetryGate(send,now),doc=host.ownerDocument;
  const element=<K extends keyof HTMLElementTagNameMap>(tag:K,value?:string)=>{const node=doc.createElement(tag);if(value!==undefined)node.textContent=value;return node;};
  const panel=element('section');panel.className='retry-review';panel.setAttribute('aria-label','Review routine retry');
  const title=element('h2','Review routine retry'),details=element('div'),warning=element('div');
  title.tabIndex=-1;
  const context=element('div'),workspace=element('p'),run=element('p');
  context.setAttribute('role','group');context.setAttribute('aria-label','Selected failed run');
  context.append(element('p','The synthetic run failed to finish. Its effect status was reviewed before retry became available.'),workspace,run);
  warning.id='retry-warning-'+ ++sequence;warning.className='retry-warning';
  warning.append(element('h3','Warning: Duplicate external effects'),element('p','Repeating this task can duplicate external effects, including effects that already succeeded. Confirming creates a separate retry request; it does not guarantee exactly-once effects.'));
  const checkbox=element('input');checkbox.type='checkbox';checkbox.setAttribute('aria-describedby',warning.id);
  const label=element('label');label.append(checkbox,doc.createTextNode(' I understand that external effects may repeat.'));
  const confirm=element('button','Confirm retry');confirm.type='button';confirm.setAttribute('aria-describedby',warning.id);
  const cancel=element('button','Cancel');cancel.type='button';
  const status=element('p','No eligible failed run selected.');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const actions=element('div');actions.className='retry-actions';actions.append(cancel,confirm);
  details.append(context,warning,label,actions);panel.append(title,details,status);host.append(panel);
  let active=true,revision=0;
  const restoreFocus=()=>{if(details.contains(doc.activeElement))title.focus();};
  const draw=()=>{
    const selected=gate.snapshot();
    if(!selected||doc.activeElement===confirm)restoreFocus();
    workspace.textContent=selected?'Workspace: '+selected.workspace:'';
    run.textContent=selected?'Run: '+selected.run:'';
    details.hidden=!selected;checkbox.checked=false;checkbox.disabled=!selected;confirm.disabled=true;cancel.disabled=false;
  };
  draw();
  checkbox.addEventListener('change',()=>{gate.acknowledge(checkbox.checked);confirm.disabled=!gate.enabled();});
  cancel.addEventListener('click',()=>{if(cancel.disabled)return;revision++;gate.cancel();draw();status.textContent='Retry cancelled. No request sent.';});
  confirm.addEventListener('click',()=>{if(!active)return;if(!gate.enabled()){gate.cancel();draw();status.textContent='Review expired or changed. Review again.';return;}const current=revision;
    restoreFocus();confirm.disabled=true;checkbox.disabled=true;cancel.disabled=true;status.textContent='Submitting reviewed retry…';
    void gate.confirm().then(result=>{if(!active||current!==revision||result==='retired')return;draw();status.textContent=result==='submitted'?'Retry request submitted. Execution is not confirmed.':result==='uncertain'?'Retry result unknown. Reconcile before making another request.':'Review expired or changed. Review again.';});
  });
  const offline=()=>connection(false),online=()=>connection(true);
  function connection(connected:boolean){revision++;gate.connection(connected);gate.cancel();draw();status.textContent=connected?'Connection restored. Select a fresh eligible review.':'Disconnected. Review cleared; no queued retry.';}
  doc.defaultView?.addEventListener('offline',offline);doc.defaultView?.addEventListener('online',online);
  if(doc.defaultView?.navigator.onLine===false)connection(false);
  return {
    select(raw:unknown){if(!active)return;revision++;gate.select(raw);draw();status.textContent=gate.snapshot()?'Failed run eligible for review. Read warning before confirming.':'No eligible failed run selected. Reconcile unknown effects first.';},
    connection,
    dispose(){active=false;revision++;gate.cancel();doc.defaultView?.removeEventListener('offline',offline);doc.defaultView?.removeEventListener('online',online);panel.remove();}
  };
}
