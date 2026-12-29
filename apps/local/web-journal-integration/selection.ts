import type {Scope} from '../../../packages/ui/composer/model.ts';

const key='nimmee.synthetic.run';
export const validId=(v:unknown):v is string=>typeof v==='string'&&/^[-A-Za-z0-9_:.]{1,128}$/.test(v);
export const same=(a:Scope,b:Scope)=>a.viewer===b.viewer&&a.workspace===b.workspace&&a.thread===b.thread&&a.revision===b.revision;

export function createRunSelection(storage:()=>Pick<Storage,'getItem'|'setItem'>){
  let current:{scope:Scope;runId:string|null}|undefined;
  function select(scope:Scope,runId:string|null){
    if(runId!==null&&!validId(runId))throw new Error('Invalid run selection');
    current={scope:{...scope},runId};
    try{storage().setItem(key,JSON.stringify(current));}catch{}
  }
  function recover(scope:Scope):string|null{
    if(current){
      if(same(current.scope,scope))return current.runId;
      select(scope,null);
      return null;
    }
    let runId:string|null=null;
    try{
      const saved=JSON.parse(storage().getItem(key)??'null');
      if(saved?.scope&&same(saved.scope,scope)&&validId(saved.runId))runId=saved.runId;
    }catch{}
    current={scope:{...scope},runId};
    return runId;
  }
  return {select,recover};
}
