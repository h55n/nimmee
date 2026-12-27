// Contract-level integration witness, not the application journal or a live provider.
import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {type Receipt,checkMutation} from "../v1/policy.ts";
import {WireError} from "../v1/wire.ts";

test("a committed decision replays once after reopening a disposable SQLite store",async()=>{
  const folder=mkdtempSync(join(tmpdir(),"nimmee-wire-test-")), path=join(folder,"test.sqlite");
  let db:DatabaseSync|undefined;
  try {
    db=new DatabaseSync(path);
    db.exec("CREATE TABLE receipts (scope TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE decisions (slot TEXT PRIMARY KEY, version INTEGER NOT NULL); INSERT INTO decisions VALUES ('ap1', 7)");
    const a={workspaceId:"w1",subjectId:"p1",epoch:"1",authorizationRevision:"1"};
    const examples=JSON.parse(readFileSync(new URL("../v1/examples.json",import.meta.url),"utf8"));
    const body=examples.decision, effect=examples.effect;
    const now="2026-06-12T08:00:00.000Z", expiresAt="2026-06-12T08:01:00.000Z";
    const grant={workspaceId:a.workspaceId,subjectId:a.subjectId,epoch:a.epoch,grantRef:"grant-a",runId:effect.runId,accountId:effect.intent.accountId,
      operation:"demo.deliver" as const,destination:effect.intent.destination,revision:effect.grantRevision,policyRevision:effect.policyRevision,expiresAt,revoked:false};
    const preview={workspaceId:a.workspaceId,subjectId:a.subjectId,epoch:a.epoch,authorizationRevision:a.authorizationRevision,approvalId:"ap1",version:"7",
      grantRef:grant.grantRef,effectId:effect.id,runId:effect.runId,intentDigest:effect.intentDigest,grantRevision:effect.grantRevision,
      policyRevision:effect.policyRevision,expiresAt,status:"pending" as const};
    const pending={now,grant,preview,effect};
    const base={kind:"decision" as const,resourceId:"ap1",key:"request-1",ifMatch:"7",body};
    const scope=[a.workspaceId,a.subjectId,a.epoch,base.kind,base.resourceId,base.key].join("/");
    async function submit(m: typeof base, allowed=true) {
      const store=db!;
      store.exec("BEGIN IMMEDIATE");
      try {
        const row=store.prepare("SELECT body FROM receipts WHERE scope=?").get(scope);
        const prior:Receipt<string>|undefined=row?JSON.parse(String(row.body)):undefined;
        const current=store.prepare("SELECT version FROM decisions WHERE slot=?").get(m.resourceId);
        const result=await checkMutation(a,1,"w1",{visible:true,mayMutate:allowed},m,prior,String(current?.version),pending);
        if(result.kind==="apply") {
          assert.equal(store.prepare("UPDATE decisions SET version=version+1 WHERE slot=? AND version=?").run(m.resourceId,Number(m.ifMatch)).changes,1);
          const receipt:Receipt<string>={scope:result.scope,digest:result.digest,result:"decision persisted"};
          store.prepare("INSERT INTO receipts VALUES (?,?)").run(scope,JSON.stringify(receipt));
        }
        store.exec("COMMIT");return result.kind;
      } catch(e) {store.exec("ROLLBACK");throw e;}
    }
    assert.equal(await submit(base),"apply");
    db.close(); db=new DatabaseSync(path);
    assert.equal(await submit(base),"replay");
    await assert.rejects(submit({...base,body:{...body,decision:"deny"}}),(e:unknown)=>e instanceof WireError&&e.code==="key_reused");
    await assert.rejects(submit(base,false),(e:unknown)=>e instanceof WireError&&e.code==="forbidden");
    assert.equal(db.prepare("SELECT version FROM decisions WHERE slot='ap1'").get()?.version,8);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM receipts").get()?.n,1);
  } finally {db?.close();rmSync(folder,{recursive:true,force:true});}
});
