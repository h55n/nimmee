import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFixtureDiagnostics} from './phase-diagnostics.ts';

type Sample = {phase:string;count:number;firstMs:number|null;lastMs:number|null};
type Details = {command:string;process:Sample[];phases:Sample[]};
function full(value: string): Details { return JSON.parse(value) as Details; }
function read(value: string): Details { const data=full(value);return {...data,process:data.process.filter(p=>p.count>0),phases:data.phases.filter(p=>p.count>0)}; }
function sample(phase:string, firstMs:number|null, lastMs=firstMs, count=1):Sample {return {phase,count,firstMs,lastMs};}

test('separate process/start observations and exact pending command elapsed times', () => {
  let now=1000;
  const worker=createFixtureDiagnostics(()=>now);
  now=1002; worker.markProcess('spawn');
  now=1005; const startup=worker.begin('start');
  now=1006; startup.mark('send');
  now=1007; startup.mark('send-callback');
  now=1015; startup.mark('response');
  now=1016;worker.markProcess('start-ready');
  now=1020; const advance=worker.begin('advance');
  now=1021; advance.mark('send');
  now=1022; advance.mark('send-callback');
  now=8020; advance.mark('deadline');
  assert.deepEqual(read(advance.deadlineDetails()),{
    command:'advance',process:[sample('spawn',2),sample('start-request',5),sample('start-send',6),
      sample('start-send-callback',7),sample('start-response',15),sample('start-ready',16)],
    phases:[sample('begin',0),sample('send',1),sample('send-callback',2),sample('deadline',7000)],
  });
  assert.deepEqual(full(advance.deadlineDetails()).process.find(p=>p.phase==='exit'), sample('exit',null,null,0));
  assert.deepEqual(full(advance.deadlineDetails()).phases.find(p=>p.phase==='response'), sample('response',null,null,0));
  now=8022;worker.markProcess('exit');now=8023;worker.markProcess('close');
  assert.deepEqual(read(advance.deadlineDetails()).process.slice(-2),[sample('exit',7022),sample('close',7023)]);
});

test('concurrent synthetic command observations stay separate and callback is not a matched response', () => {
  let now=10;const worker=createFixtureDiagnostics(()=>now);
  const earlier=worker.begin('evidence');now=15;const later=worker.begin('close');
  now=16;earlier.mark('send-callback');now=19;later.mark('send-error');
  now=20;later.mark('response');now=7010;earlier.mark('deadline');
  assert.deepEqual(read(earlier.deadlineDetails()).phases,[sample('begin',0),sample('send-callback',6),sample('deadline',7000)]);
  assert.deepEqual(read(later.deadlineDetails()).phases,[sample('begin',0),sample('send-error',4),sample('response',5)]);
  assert.deepEqual(read(later.deadlineDetails()).process,[sample('close-request',5)]);
});

test('phase/command allowlists keep arbitrary supplied strings and objects out of bounded details', () => {
  let coerced=false;
  const payload={toString(){coerced=true;throw Error('fixture private');}};
  let now=20;const worker=createFixtureDiagnostics(()=>now);
  const command=worker.begin(payload);
  command.mark('secret-value' as never);worker.markProcess(payload as never);
  for(let n=0;n<300;n++){now+=1000;worker.markProcess('spawn');command.mark('send');}
  now+=10;command.mark('deadline');
  const detail=command.deadlineDetails();
  assert.equal(coerced,false);
  assert.ok(detail.length<4096);
  assert.deepEqual(read(detail),{command:'unknown',process:[sample('spawn',1000,60000,255)],
    phases:[sample('begin',0),sample('send',1000,60000,255),sample('deadline',60000)]});
  assert.ok(!detail.includes('secret-value')&&!detail.includes('fixture private'));
});

test('invalid, throwing and backward monotonic samples report unavailable, do not invent elapsed time', () => {
  let now=100;let throws=false;let reads=0;
  const worker=createFixtureDiagnostics(()=>{reads++;if(throws)throw Error('fixture private');return now;});
  now=102;worker.markProcess('spawn');
  now=99;worker.markProcess('start-request');
  now=NaN;const missing=worker.begin('start');
  throws=true;missing.mark('send');worker.markProcess('error');throws=false;
  now=103;missing.mark('deadline');worker.markProcess('exit');
  const before=reads;
  const detail=read(missing.deadlineDetails());
  assert.equal(reads,before);
  assert.deepEqual(detail.phases,[sample('begin',null),sample('send',null),sample('deadline',null)]);
  assert.deepEqual(detail.process,[sample('spawn',2),sample('start-request',null,null,2),sample('start-send',null),sample('exit',3),sample('error',null)]);
  const noClock=createFixtureDiagnostics(()=>-1); const late=noClock.begin('close');late.mark('deadline');
  assert.deepEqual(read(late.deadlineDetails()).phases,[sample('begin',null),sample('deadline',null)]);
});
