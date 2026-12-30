import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {prepareTsv,parseRangeA1} from "../../../packages/ui/table/presentation.ts";
import {ArtifactWorkbookUnavailable} from "./index.ts";
import {createWorkbookFixture,sampleSource} from "./fixture.ts";
const unavailable=(error:unknown)=>error instanceof ArtifactWorkbookUnavailable&&error.code==="unavailable"&&error.message==="Selected artifact workbook unavailable"&&!Object.hasOwn(error,"cause");
function rows(f:ReturnType<typeof createWorkbookFixture>){return f.db.prepare("SELECT id,length_bytes,digest,state,content FROM artifact_intake_v1 ORDER BY id").all();}

test("actual complete selected JSON workbook survives reopen, retains literal data and safe range behavior",async t=>{
  const f=createWorkbookFixture();t.after(()=>f.close());
  const a=await f.add(sampleSource,"selected");await f.add('{"sheets":[{"id":"hidden","title":"UNSELECTED_CANARY","columns":["X"],"rows":[[1]]}]}',"unselected");
  const b=f.select(a.id);f.reopen();const before=rows(f);
  const result=f.invoke(b);assert.equal(result.source,sampleSource);assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.workbook));
  assert.equal(result.workbook.sheets.length,2);const sheet=result.workbook.sheets[0];
  assert.ok(Object.is(sheet.rows[0][1],-0));assert.equal(sheet.rows[1][0],"Line\nBreak");assert.equal(sheet.rows[2][0],"<literal>");
  assert.equal(result.source.includes("UNSELECTED_CANARY"),false);
  const copy=prepareTsv(sheet,parseRangeA1(sheet,"A1:B2"));assert.equal(copy.status,"ready");
  if(copy.status==="ready"){assert.equal(copy.text,"Alpha\t-0\nLine\\nBreak\t7");assert.equal(copy.escapedCells,1);}
  assert.deepEqual(prepareTsv(sheet,parseRangeA1(sheet,"B3")),{status:"blocked",reason:"formula-like-text",address:"B3"});
  assert.deepEqual(rows(f),before);
});

test("only complete valid selected application/json is accepted; no plain/truncated/quarantine/reserved source",async t=>{
  const f=createWorkbookFixture();t.after(()=>f.close());
  const large=JSON.stringify({sheets:[{id:"large",title:"Large",columns:["X"],rows:Array.from({length:3},()=>["x".repeat(3000)])}]});
  const bad=await f.add('{"sheets":[]}',"invalid"),plain=await f.add(sampleSource,"plain","text/plain"),truncated=await f.add(large,"large"),
    reserved=await f.add(sampleSource,"reserved","application/json","reserved"),quarantine=await f.add(sampleSource,"quarantine","application/json","quarantined");
  const before=rows(f);
  for(const item of [bad,plain,truncated,reserved,quarantine])assert.throws(()=>f.invoke(f.select(item.id)),unavailable);
  assert.deepEqual(rows(f),before);
});

test("foreign binding, foreign artifact, changed selection and revoked current read are opaque",async t=>{
  const f=createWorkbookFixture();t.after(()=>f.close());
  const a=await f.add(sampleSource,"selected"),other=await f.add(sampleSource,"other"),b=f.select(a.id),before=rows(f);
  assert.throws(()=>f.invoke({...b,artifactId:other.id}),unavailable);
  for(const k of ["workspaceId","subjectId","authorizationRevision","storeRef","sessionRef","selectionRevision"] as const)assert.throws(()=>f.invoke({...b,[k]:"foreign"}),unavailable);
  f.setEnabled(false);assert.throws(()=>f.invoke(b),unavailable);f.setEnabled(true);
  f.setUnderlying(null);assert.throws(()=>f.invoke(b),unavailable);
  assert.deepEqual(rows(f),before);
});

test("second complete read is independently fenced; changed selection or exact source during read withholds workbook",async t=>{
  const f=createWorkbookFixture();t.after(()=>f.close());
  const a=await f.add(sampleSource,"selected"),other=await f.add(sampleSource,"other"),b=f.select(a.id);
  let calls=0;
  f.setHook(()=>{if(++calls===3)f.select(other.id);});
  assert.throws(()=>f.invoke(b),unavailable);assert.equal(calls,3);
  const live=f.select(a.id);calls=0;
  f.setHook(()=>{if(++calls===3){const changed=Buffer.from(sampleSource.replace("Alpha","Bravo"));
    f.db.prepare("UPDATE artifact_intake_v1 SET content=?,digest=? WHERE id=?").run(changed,createHash("sha256").update(changed).digest("hex"),a.id);}});
  assert.throws(()=>f.invoke(live),unavailable);assert.equal(calls,4);
  f.setHook(undefined);assert.equal(f.invoke(live).workbook.sheets[0].rows[0][0],"Bravo");
});
