import {HistoryModel,type HistoryRead,type HistorySelection,type HistoryUnavailable} from '../../../packages/ui/host-workspace/model.ts';
import {mountHostWorkspace} from '../../../packages/ui/host-workspace/view.ts';
import type {FixtureContext} from './host.ts';

type Owner=Readonly<{context:FixtureContext;generation:number}>;
type Options=Readonly<{
  current:()=>Owner|null;blocked:()=>boolean;onReconnect:()=>void;onRetire:()=>void;
  onOpen:(selection:HistorySelection,signal:AbortSignal)=>void;
}>;
export function mountFixtureWorkspace(root:HTMLElement,options:Options){
  const model=new HistoryModel();
  let owner:Owner|null=null,challengeGeneration=0,operation:AbortController|null=null,detail:AbortController|null=null,
    choice:HistorySelection|null=null,timer:number|undefined,message='';
  const view=mountHostWorkspace(root,{
    onRefresh(){if(options.blocked())return;if(!options.current())options.onReconnect();else void refresh();},
    onPage(direction){void page(direction);},
    onRun(p,row){
      if(options.blocked()||!live())return;
      const selection=model.choose(p,row,performance.now());if(!selection)return;
      cancelDetail();options.onRetire();
      choice=selection;view.selectionStatus('Opening the exact local run…');const controller=new AbortController();detail=controller;
      options.onOpen(selection,controller.signal);
    }
  });
  function live(){
    const current=options.current();
    return !!owner&&!!current&&owner.context===current.context&&owner.generation===current.generation&&!document.hidden&&navigator.onLine;
  }
  function cancelDetail(){choice=null;detail?.abort();detail=null;view.selectionStatus('');}
  function render(){view.render(model.view(performance.now()),options.blocked(),message);}
  function retire(reason:HistoryUnavailable,note=''){
    operation?.abort();operation=null;cancelDetail();owner=null;
    if(timer!==undefined){window.clearTimeout(timer);timer=undefined;}
    model.retire(reason);message=note;render();options.onRetire();
  }
  function expired(){retire('unknown','The history snapshot has expired. Refresh history to continue.');}
  function arm(){
    if(timer!==undefined)window.clearTimeout(timer);
    const remaining=model.remaining(performance.now());
    if(remaining===null){expired();return;}
    timer=window.setTimeout(expired,Math.max(1,Math.ceil(remaining)));
  }
  async function fetchPage(request:HistoryRead){
    operation?.abort();const controller=new AbortController();operation=controller;
    render();arm();
    const active=()=>operation===controller&&live()&&model.view(performance.now()).status==='loading';
    try{
      const path='/fixture/history/'+request.scope.challenge+(request.target===null?'':'/page/'+request.target);
      const response=await fetch(path,{signal:controller.signal,headers:owner?.context.binding?{'x-nimmee-room-binding':owner.context.binding}:{}});
      if(!active()){if(operation===controller)expired();return;}
      if(response.status===412){retire('unknown','An anchored run changed or the snapshot expired. Refresh history to continue.');return;}
      if(!response.ok){retire('error');return;}
      const raw=await response.json();
      if(!active()){if(operation===controller)expired();return;}
      if(!model.receive(request,raw,performance.now())){retire('error','The history page is not current or is unusable. Refresh history.');return;}
      operation=null;render();arm();
    }catch{if(operation===controller)retire('error');}
  }
  async function refresh(){
    retire('unknown');const current=options.current();
    if(!current||document.hidden||!navigator.onLine)return;
    const {scope,agent}=current.context,authorizationRevision=Number(scope.revision);
    if(!Number.isSafeInteger(authorizationRevision)||authorizationRevision<=0||String(authorizationRevision)!==scope.revision||
      !Number.isSafeInteger(++challengeGeneration))return;
    owner=current;
    const request=model.begin({viewerId:scope.viewer,workspaceId:scope.workspace,threadId:scope.thread,agentId:agent,authorizationRevision,
      challenge:crypto.randomUUID()+':'+challengeGeneration},performance.now());
    if(request)await fetchPage(request);
    else retire('error');
  }
  async function page(direction:'next'|'previous'){
    if(options.blocked()||!live())return;
    const request=model.navigate(direction,performance.now());if(!request)return;
    cancelDetail();message='';render();options.onRetire();await fetchPage(request);
  }
  function currentSelection(selection:HistorySelection){
    return choice===selection&&live()&&model.currentSelection(selection,performance.now());
  }
  function limitApproval(selection:HistorySelection,expiry:unknown){
    if(!currentSelection(selection)||!model.limitApproval(selection,expiry,performance.now())){expired();return false;}
    arm();return true;
  }
  function sync(){
    if(owner&&model.remaining(performance.now())===null){expired();return;}
    render();
  }
  render();
  return {refresh,retire,cancelDetail,currentSelection,limitApproval,sync,opened(selection:HistorySelection){if(currentSelection(selection))view.selectionStatus('Exact run opened. No decision has been made.');},decisionRefused(){view.selectionStatus(live()&&model.view(performance.now()).status==='current'?
    'Decision refused. Open the current run from history to review again.':'Decision refused. Refresh history to review the current run.');},
    focusRun:view.focusRun,focusRefresh:view.focusRefresh};
}
export type {HistorySelection};
