import assert from "node:assert/strict";
import {performance} from "node:perf_hooks";
import {createSlashCompletion,LIMITS} from "./model.ts";
import type {Command,Snapshot} from "./model.ts";

const commands:readonly Command[]=Array.from({length:LIMITS.commands},(_,i)=>({
  id:"fixture-"+i,name:"command-"+i,label:"Command "+i,description:"Synthetic command description",available:true,reason:"",
  args:[{name:"format",kind:"choice",required:true,choices:Array.from({length:4},(_,j)=>({id:"choice-"+j,label:"Choice "+j,value:"value-"+j}))}]
}));
const prefix="x\n".repeat((LIMITS.draft-2)/2);
const current:Snapshot={scope:{viewer:"fixture",workspace:"workspace",thread:"thread",revision:"r1"},enabled:true,
  commands,draft:{text:prefix+"/c",selection:{start:LIMITS.draft,end:LIMITS.draft}}};
const model=createSlashCompletion({current:()=>current,replaceDraft:()=>assert.fail("Benchmark must never edit")});
model.refresh();
for(let i=0;i<10;i++)assert.equal(model.view().rows.length,LIMITS.commands);
const samples:number[]=[];
for(let i=0;i<101;i++){const start=performance.now();assert.equal(model.view().rows.length,LIMITS.commands);samples.push(performance.now()-start)}
samples.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({scope:"synthetic pure model, no DOM or network",samples:samples.length,commands:LIMITS.commands,
  choices:LIMITS.totalChoices,draftUnits:LIMITS.draft,medianMs:Number(samples[50].toFixed(3)),p95Ms:Number(samples[95].toFixed(3)),maxMs:Number(samples[100].toFixed(3))})+"\n");
