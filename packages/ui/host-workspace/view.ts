import {runStates,type HistoryPage,type HistoryRow,type HistoryView} from './model.ts';

type Actions=Readonly<{onRefresh:()=>void;onPage:(direction:'previous'|'next')=>void;onRun:(page:HistoryPage,row:HistoryRow)=>void}>;
const statusText={unknown:'History unavailable. Refresh to see current local runs.',offline:'Disconnected. History and agent counts unavailable.',error:'History could not be checked. Refresh to try again.',loading:'Checking the local host…'} as const;
export function mountHostWorkspace(root:HTMLElement,actions:Actions){
  const doc=root.ownerDocument;
  function el<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string){const n=doc.createElement(tag);if(text!==undefined)n.textContent=text;return n;}
  function utc(value:string){const t=el('time',value.replace('T',' ').replace('Z',' UTC'));t.dateTime=value;return t;}
  const localFormat=new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'shortOffset'});
  function local(value:string){const t=el('time',localFormat.format(new Date(value)));t.dateTime=value;return t;}
  function technical<K extends keyof HTMLElementTagNameMap>(tag:K){const node=el(tag);node.classList.add('history-technical');return node;}
  function button(text:string){const b=el('button',text);b.type='button';return b;}
  const shell=el('section');shell.className='host-workspace';shell.setAttribute('aria-label','Local agent and run history');
  const heading=el('h2','Run history');heading.tabIndex=-1;
  const refresh=button('Refresh history');refresh.className='history-refresh';
  const header=el('header');header.className='history-header';header.append(heading,refresh);
  const status=el('p');status.className='history-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.setAttribute('aria-atomic','true');
  const selectionStatus=el('p');selectionStatus.className='history-selection-status';selectionStatus.setAttribute('role','status');selectionStatus.hidden=true;
  const summary=el('div');summary.className='history-summary';summary.hidden=true;
  const rows=el('ul');rows.className='history-list';rows.hidden=true;rows.setAttribute('aria-label','Runs on this history page');
  const nav=el('nav');nav.setAttribute('aria-label','Run history pages');nav.className='history-pages';nav.hidden=true;
  const previous=button('Previous (newer)'),next=button('Next (older)');previous.className='history-previous';next.className='history-next';nav.append(previous,next);
  shell.append(header,status,summary,rows,nav,selectionStatus);root.append(shell);
  let page:HistoryPage|null=null,blocked=true,busy=false,view:HistoryView|null=null;
  const activeRows=new Map<string,HTMLButtonElement>();
  function focusNeutral(){heading.focus({preventScroll:true});}
  function enabled(node:HTMLButtonElement){return node.isConnected&&shell.contains(node)&&!node.disabled&&!blocked;}
  refresh.addEventListener('click',()=>{if(enabled(refresh))actions.onRefresh();});
  previous.addEventListener('click',()=>{if(enabled(previous)&&page?.page.previous)actions.onPage('previous');});
  next.addEventListener('click',()=>{if(enabled(next)&&page?.page.next)actions.onPage('next');});
  function controls(){
    refresh.disabled=blocked||busy;
    previous.disabled=blocked||!page?.page.previous;
    next.disabled=blocked||!page?.page.next;
    for(const b of activeRows.values())b.disabled=blocked;
  }
  function render(nextView:HistoryView,locked:boolean,message=''){
    blocked=locked;busy=nextView.status==='loading';
    const nextPage=nextView.status==='current'?nextView.page:null;
    const changed=view!==nextView;
    const focused=doc.activeElement,hadOldFocus=summary.contains(focused)||rows.contains(focused)||nav.contains(focused),refreshLosesFocus=focused===refresh&&(blocked||busy);
    view=nextView;
    shell.dataset.state=nextView.status;
    if(nextPage===null){
      const text=message||statusText[nextView.status as keyof typeof statusText];
      if(status.textContent!==text)status.textContent=text;
      if(page!==null||changed){summary.replaceChildren();rows.replaceChildren();activeRows.clear();}
      page=null;shell.removeAttribute('data-technical');summary.hidden=rows.hidden=nav.hidden=true;controls();if(hadOldFocus||refreshLosesFocus)focusNeutral();return;
    }
    if(page!==nextPage){
      page=nextPage;shell.removeAttribute('data-technical');summary.replaceChildren();rows.replaceChildren();activeRows.clear();
      const count=el('strong',String(page.agent.total));count.className='history-total';
      status.textContent=page.agent.total===1?'1 run in the anchored history':page.agent.total+' runs in the anchored history';
      const agent=el('p');agent.className='history-agent';agent.append(el('strong','Current fixture agent'),'Device journal');
      const technicalToggle=button('Show technical history details');technicalToggle.className='history-technical-toggle';technicalToggle.setAttribute('aria-expanded','false');
      technicalToggle.addEventListener('click',()=>{
        if(!technicalToggle.isConnected||page!==nextPage)return;
        const open=shell.dataset.technical!=='open';
        if(open)shell.dataset.technical='open';else shell.removeAttribute('data-technical');
        technicalToggle.setAttribute('aria-expanded',String(open));technicalToggle.textContent=open?'Hide technical history details':'Show technical history details';
      });
      const agentId=technical('p');agentId.classList.add('history-exact');agentId.append('Agent ID: ',el('bdi',page.agent.agentId));
      const aggregate=el('div');aggregate.className='history-aggregate';
      const totalLabel=el('p');totalLabel.append(count,' runs at this check');aggregate.append(totalLabel);
      const counts=el('dl');counts.className='history-counts';
      for(const state of runStates){const item=el('div');item.append(el('dt',state),el('dd',String(page.agent.statusCounts[state])));counts.append(item);}
      aggregate.append(counts);
      const timing=el('p');timing.className='history-time';timing.append('Snapshot anchored ',local(page.anchorObservedAt),' · Page checked ',local(page.observedAt));
      const zone=el('p','Times shown in your browser time zone: '+localFormat.resolvedOptions().timeZone);zone.className='history-time-zone';
      const exactTiming=technical('p');exactTiming.classList.add('history-exact');exactTiming.append('Snapshot anchored ',utc(page.anchorObservedAt),' · Page checked ',utc(page.observedAt),' · Expires ',utc(page.expiresAt));
      const note=el('p','New runs appear after Refresh history. If an anchored run changes, refresh to continue.');note.className='history-note';
      summary.append(agent,aggregate,timing,zone,note,technicalToggle,agentId,exactTiming);
      if(page.rows.length===0){const item=el('li','No runs in this fixture room and agent yet.');item.className='history-empty';rows.append(item);}
      for(const [index,row] of page.rows.entries()){
        const item=el('li'),b=button('');b.className='history-row';b.dataset.runId=row.runId;
        const top=el('span');top.className='history-row-title';const state=el('strong',row.state);state.className='history-run-state';
        const ordinal=el('span','Run '+(index+1)+' on this page');ordinal.className='history-row-ordinal';
        top.append(state,ordinal,el('span','Open run'));
        const id=el('bdi',row.runId);id.className='history-run-id history-technical';
        const created=el('span');created.className='history-row-time';created.append('Created ',local(row.createdAt));
        const updated=el('span');updated.className='history-row-time';updated.append('State changed ',local(row.stateChangedAt));
        const exact=technical('span');exact.classList.add('history-exact');exact.append('Created ',utc(row.createdAt),' · State changed ',utc(row.stateChangedAt));
        b.append(top,created,updated,id,exact);item.append(b);rows.append(item);activeRows.set(row.runId,b);
        b.addEventListener('click',()=>{
          if(enabled(b)&&page===nextPage&&activeRows.get(row.runId)===b&&rows.contains(b))actions.onRun(nextPage,row);
        });
      }
      summary.hidden=rows.hidden=false;nav.hidden=page.page.previous===null&&page.page.next===null;
      rows.scrollTop=0;
      if(hadOldFocus)focusNeutral();
    }
    if(message)status.textContent=message;
    controls();if(refreshLosesFocus)focusNeutral();
  }
  return {render,selectionStatus(text:string){selectionStatus.textContent=text;selectionStatus.hidden=!text;},focusNeutral,focusRun(runId:string){const b=activeRows.get(runId);if(b&&enabled(b))b.focus();else focusNeutral();},focusRefresh(){if(enabled(refresh))refresh.focus({preventScroll:true});else focusNeutral();}};
}
