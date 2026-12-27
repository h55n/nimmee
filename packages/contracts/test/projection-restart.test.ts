import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {v1,parseVersioned} from "../v1/wire.ts";
import {planProjection,seenEvent,type Checkpoint,type SeenEvent} from "../v1/replay.ts";

test("a missing aggregate version prevents durable cursor advance until authorized refresh",()=>{
  const directory=mkdtempSync(join(tmpdir(),"nimmee-projection-test-")),path=join(directory,"store.sqlite");
  let db=new DatabaseSync(path);
  const a={workspaceId:"w1",subjectId:"p1",epoch:"4",authorizationRevision:"1"};
  const p=parseVersioned(v1.page,JSON.parse(readFileSync(new URL("../v1/examples.json",import.meta.url),"utf8")).page);
  const e1=p.events[0], e3={...e1,id:"next",seq:"93",aggregate:{...e1.aggregate,version:"3"}};
  const input={...p,events:[e1,e3]}, saved:Checkpoint={...a,cursor:p.after,lastVisibleSeq:"81"};
  try {
    db.exec("CREATE TABLE checkpoint(value TEXT); CREATE TABLE aggregate(id TEXT PRIMARY KEY, version TEXT); CREATE TABLE seen(id TEXT PRIMARY KEY, body TEXT);");
    db.prepare("INSERT INTO checkpoint VALUES(?)").run(JSON.stringify(saved));
    function apply() {
      db.exec("BEGIN IMMEDIATE");
      try {
        const cp:Checkpoint=JSON.parse(String(db.prepare("SELECT value FROM checkpoint").get()?.value));
        const plan=planProjection(a,cp,input,
          id=>{const row=db.prepare("SELECT body FROM seen WHERE id=?").get(id);return row?JSON.parse(String(row.body)) as SeenEvent:undefined;},
          resource=>{const row=db.prepare("SELECT version FROM aggregate WHERE id=?").get(resource.id);return row?String(row.version):undefined;});
        if(plan.kind==="refresh_required"){db.exec("ROLLBACK");return plan.kind;}
        for(const event of plan.events)db.prepare("INSERT INTO aggregate VALUES(?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version").run(event.aggregate.id,event.aggregate.version);
        for(const event of plan.seen)db.prepare("INSERT INTO seen VALUES(?,?)").run(event.id,JSON.stringify(seenEvent(event)));
        db.prepare("UPDATE checkpoint SET value=?").run(JSON.stringify(plan.next));
        db.exec("COMMIT");return plan.kind;
      }catch(e){db.exec("ROLLBACK");throw e;}
    }
    assert.equal(apply(),"refresh_required");
    db.close();db=new DatabaseSync(path);
    assert.equal(db.prepare("SELECT count(*) AS n FROM seen").get()?.n,0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM aggregate").get()?.n,0);
    assert.equal(JSON.parse(String(db.prepare("SELECT value FROM checkpoint").get()?.value)).cursor,p.after);
    // Fixture supplies the verified resource refresh at version 2; no stale v1 projection is applied.
    db.prepare("INSERT INTO aggregate VALUES(?,?)").run(e1.aggregate.id,"2");
    assert.equal(apply(),"apply");
    db.close();db=new DatabaseSync(path);
    assert.equal(db.prepare("SELECT version FROM aggregate").get()?.version,"3");
    assert.equal(db.prepare("SELECT count(*) AS n FROM seen").get()?.n,2);
    assert.equal(JSON.parse(String(db.prepare("SELECT value FROM checkpoint").get()?.value)).cursor,p.nextCursor);
  }finally{db.close();rmSync(directory,{recursive:true,force:true});}
});
