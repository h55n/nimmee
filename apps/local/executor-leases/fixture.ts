import {DatabaseSync} from "node:sqlite";
import {LeaseAuthority,type Executor,type Scope,type Step} from "./authority.ts";

export const scope:Scope={workspace:"synthetic-workspace",epoch:1};
export const e1:Executor={scope,id:"executor-a",host:"host-local",capability:1};
export const e2:Executor={scope,id:"executor-b",host:"host-local",capability:1};
export const step:Step={scope,run:"run-a",step:"step-a",host:e1.host,dispatch:"dispatch-a",deadline:100_000};

export function connect(path:string, clock:()=>number) {
  const db=new DatabaseSync(path,{timeout:3000,enableForeignKeyConstraints:true,enableDoubleQuotedStringLiterals:false});
  return {db,authority:new LeaseAuthority(db,clock)};
}
export function setup(a:LeaseAuthority) {
  a.registerWorkspace(scope);a.registerExecutor(e1);a.registerExecutor(e2);a.queue(step);
}
