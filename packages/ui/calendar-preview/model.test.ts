import assert from "node:assert/strict";
import test from "node:test";
import {createCalendarPreview,offsetLabel} from "./model.ts";
import type {Draft,Kind} from "./model.ts";
import {previewCalendar} from "../../core/src/calendar-occurrences.ts";
const utc=(s:string)=>s+":00.000Z";
const baseline={rule:{kind:"weekly",isoWeekday:"7",time:"02:30"},zone:"America/New_York",afterUtc:utc("2024-03-03T07:29")} as const;
test("weekly DST gap uses actual core output with offset changes and no invented instant",()=>{
  const m=createCalendarPreview(baseline),r=m.calculate()!;
  assert.deepEqual(r,previewCalendar({kind:"weekly",isoWeekday:7,time:"02:30"},baseline.zone,baseline.afterUtc));
  assert.deepEqual(r.occurrences.map(o=>[o.utc,offsetLabel(o.offsetSeconds)]),[
    [utc("2024-03-03T07:30"),"UTC-05:00"],[utc("2024-03-17T06:30"),"UTC-04:00"],[utc("2024-03-24T06:30"),"UTC-04:00"]]);
  assert.equal(r.gaps,"skip");assert.equal(r.folds,"earlier");
});
test("fold earlier and exclusive cursor rather than duplicate during repeated wall time",()=>{
  const m=createCalendarPreview({...baseline,rule:{kind:"weekly",isoWeekday:"7",time:"01:30"},afterUtc:utc("2024-11-03T05:29")});
  assert.equal(m.calculate()?.occurrences[0].utc,utc("2024-11-03T05:30"));
  m.setCursor(utc("2024-11-03T05:30"));
  assert.equal(m.view().result,null);assert.equal(m.calculate()?.occurrences[0].utc,utc("2024-11-10T06:30"));
});
test("valid zero results for skipped one-off are distinct from invalid input",()=>{
  const m=createCalendarPreview({...baseline,rule:{kind:"once",date:"2024-03-10",time:"02:30"}});
  assert.equal(m.calculate()?.occurrences.length,0);assert.equal(m.view().status,"ready");
  assert.match(m.view().message,/No future occurrence/);
  m.setField("date","2024-02-30");assert.equal(m.calculate(),null);assert.equal(m.view().status,"invalid");
});
test("monthly missing day, last-day, annual leap rules reuse exact core outputs",()=>{
  for(const [draft,rule] of [
    [{kind:"monthly",day:"31",time:"00:00"},{kind:"monthly",day:31,time:"00:00"}],
    [{kind:"last-day",time:"00:00"},{kind:"last-day",time:"00:00"}],
    [{kind:"annual",month:"2",day:"29",time:"12:00"},{kind:"annual",month:2,day:29,time:"12:00"}],
  ] as const){
    const m=createCalendarPreview({rule:draft,zone:"Asia/Kolkata",afterUtc:utc("2024-01-01T00:00")});
    assert.deepEqual(m.calculate(),previewCalendar(rule,"Asia/Kolkata",utc("2024-01-01T00:00")));
  }
});
test("interval elapsed UTC anchor across zone change and exact milliseconds",()=>{
  const m=createCalendarPreview({rule:{kind:"interval",anchorUtc:"2024-03-10T06:30:00.500Z",everySeconds:"3600"},zone:"America/New_York",afterUtc:utc("2024-03-10T06:29")});
  const r=m.calculate()!;
  assert.deepEqual(r.occurrences.map(o=>o.utc),["2024-03-10T06:30:00.500Z","2024-03-10T07:30:00.500Z","2024-03-10T08:30:00.500Z"]);
  assert.deepEqual(r.occurrences.map(o=>offsetLabel(o.offsetSeconds)),["UTC-05:00","UTC-04:00","UTC-04:00"]);
  m.setZone("Asia/Kathmandu");assert.equal(m.view().result,null);
  assert.deepEqual(m.calculate()?.occurrences.map(o=>o.utc),r.occurrences.map(o=>o.utc));
});
test("all four field mutation paths clear prior preview and switching kind blanks rule-specific fields",()=>{
  const m=createCalendarPreview(baseline);
  for(const change of [()=>m.setZone("UTC"),()=>m.setCursor(utc("2024-03-03T07:30")),()=>m.setField("time","03:30"),()=>m.setKind("once")]){
    assert.ok(m.calculate());assert.ok(change());assert.equal(m.view().result,null);assert.equal(m.view().status,"idle");
  }
  assert.deepEqual(m.view().draft.rule,{kind:"once",date:"",time:""});
  assert.equal(m.view().draft.zone,"UTC");
});
test("unsupported kind/field and out-of-bounds data never change rule",()=>{
  const m=createCalendarPreview(baseline);m.calculate();
  assert.equal(m.setKind("cron" as Kind),false);
  assert.equal(m.setField("anchorUtc",utc("2024-01-01T00:00")),false);
  assert.equal(m.setZone("x".repeat(101)),false);
  assert.equal(m.setField("time","08:300"),false);
  assert.equal(m.view().status,"ready");
});
test("wrong zone, malformed cursor and nondecimal interval are invalid, never silently replaced",()=>{
  const m=createCalendarPreview(baseline);m.calculate();
  m.setZone("+05:30");assert.equal(m.calculate(),null);assert.equal(m.view().status,"invalid");
  m.setZone("Asia/Kolkata");m.setCursor("2024-03-03T07:29");
  assert.equal(m.calculate(),null);m.setCursor(utc("2024-03-03T07:29"));
  m.setKind("interval");m.setField("anchorUtc",utc("2024-03-03T07:30"));m.setField("everySeconds","1e3");
  assert.equal(m.calculate(),null);assert.match(m.view().message,/whole numbers/);
});
test("offset presentation preserves nonhour and historical seconds",()=>{
  assert.equal(offsetLabel(20700),"UTC+05:45");assert.equal(offsetLabel(-2670),"UTC-00:44:30");
  assert.equal(offsetLabel(0),"UTC+00:00");assert.throws(()=>offsetLabel(NaN));assert.throws(()=>offsetLabel(86401));
});
test("strict explicit initial fields, immutable preview and disposed state",()=>{
  const m=createCalendarPreview({...baseline,rule:{kind:"weekly",time:"02:30"} as Draft["rule"]});
  assert.equal(m.view().draft.zone,"");assert.equal(m.calculate(),null);
  const n=createCalendarPreview(baseline);const r=n.calculate()!;
  assert.ok(Object.isFrozen(r));assert.ok(Object.isFrozen(r.occurrences));assert.ok(Object.isFrozen(r.occurrences[0]));
  n.dispose();assert.equal(n.calculate(),null);assert.equal(n.setZone("UTC"),false);
});
