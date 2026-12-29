import {decodeReadReply,type ReadReply,type ReadView} from './model.ts';
export type ReadTransport={refresh():Promise<unknown>;mark():Promise<unknown>};
export function mountConversationReadMarker(container:HTMLElement,transport:ReadTransport){
  const doc=container.ownerDocument;
  function el<K extends keyof HTMLElementTagNameMap>(tag:K,content?:string){const e=doc.createElement(tag);if(content!==undefined)e.textContent=content;return e;}
  const panel=el('section');panel.className='read-marker';panel.setAttribute('aria-label','Displayed conversation read status');
  const title=el('h2','Displayed messages');
  const intro=el('p','Advance your local read marker through the last displayed message. Earlier messages are included; later messages and other viewers are unchanged. A separate manual unread flag stays unchanged.');
  const actions=el('div');actions.className='read-actions';
  const refresh=el('button','Refresh read status');refresh.type='button';
  const mark=el('button','Mark displayed messages read');mark.type='button';actions.append(refresh,mark);
  const status=el('p','Refresh the selected message window.');status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.setAttribute('aria-atomic','true');
  const result=el('section');result.className='read-result';result.setAttribute('aria-label','Selected displayed message window');result.hidden=true;
  panel.append(title,intro,actions,status,result);container.append(panel);
  let active=true,busy=false,current:ReadView|undefined;
  function controls(){refresh.setAttribute('aria-disabled',String(busy));mark.setAttribute('aria-disabled',String(busy||!current||current.displayedRead));if(busy)panel.setAttribute('aria-busy','true');else panel.removeAttribute('aria-busy');}
  function clear(){current=undefined;result.replaceChildren();result.hidden=true;controls();}
  function display(view:ReadView){
    current=view;result.replaceChildren();result.hidden=false;
    const heading=el('h3',view.displayedRead?'Displayed range marked read':'Displayed range not fully marked read');
    const unread=el('p',view.manualUnread?'Manual unread remains set.':view.hasUnread?'Unread state remains.':'No current unread state.');unread.className='read-summary';
    const list=el('ol');list.className='read-messages';
    for(const message of view.messages){const row=el('li');const body=el('p',message.text);body.className='read-text';const state=el('span',message.read?'Read':'Not marked read');state.className='read-badge';row.append(body,state);list.append(row);}
    result.append(heading,unread,list);controls();
  }
  function failure(reply:ReadReply|undefined,operation:'refresh'|'mark'){
    if(reply?.kind==='denied'){status.textContent='The selected displayed-range proof is not currently authorized. No messages are shown.';return;}
    if(operation==='mark'){status.textContent='Read change not confirmed. Refresh read status before another action.';return;}
    status.textContent='Current read status is unavailable. Refresh again when ready.';
  }
  async function run(operation:'refresh'|'mark'){
    if(!active||busy||(operation==='mark'&&(!current||current.displayedRead)))return;
    busy=true;clear();status.textContent=operation==='mark'?'Marking the displayed range…':'Refreshing read status…';
    try{
      const raw=await (operation==='mark'?transport.mark():transport.refresh());if(!active)return;
      const reply=decodeReadReply(raw);if(!active)return;
      if(operation==='refresh'&&reply?.kind==='view'){display(reply);status.textContent='Current read status loaded.';}
      else if(operation==='mark'&&reply?.kind==='marked'){display(reply.view);status.textContent='Displayed messages marked read.';}
      else failure(reply,operation);
    }catch{if(active)failure(undefined,operation);}
    finally{if(active){busy=false;controls();}}
  }
  const load=()=>{void run('refresh');};const change=()=>{void run('mark');};
  refresh.addEventListener('click',load);mark.addEventListener('click',change);controls();
  return {dispose(){if(!active)return;active=false;clear();refresh.removeEventListener('click',load);mark.removeEventListener('click',change);panel.remove();}};
}
