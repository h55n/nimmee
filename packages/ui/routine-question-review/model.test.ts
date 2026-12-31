import assert from 'node:assert/strict';
import test from 'node:test';
import {questionReview,readQuestion,type Submission} from './model.ts';

const scope = {workspace:'fixture-a',task:'task-1'};
const q = {...scope,id:'q-1',revision:'1',kind:'choice',prompt:'Which folder?',choices:[{id:'one',label:'Weekly'},{id:'two',label:'Archive'}]};
const receipt = ({workspace,task,id,revision}: Submission) => ({kind:'fixture-recorded',workspace,task,id,revision});

test('typed scope validation rejects malformed questions and keeps literal text inert',()=>{
 const literal = {...q,prompt:'<img src=x>',choices:[{id:'one',label:'<b>Weekly</b>'},{id:'two',label:'Archive'}]};
 const safe = readQuestion(literal,scope);
 assert.equal(safe?.prompt,'<img src=x>');
 assert.equal(safe?.kind === 'choice' && safe.choices[0]?.label,'<b>Weekly</b>');
 for(const candidate of [null,{...q,workspace:'other'},{...q,task:'other'},{...q,id:'not/safe'},{...q,revision:'01'},
   {...q,revision:1},{...q,prompt:'x\u202ey'},{...q,kind:'private'},{...q,choices:[q.choices[0],q.choices[0]]}]) {
   assert.equal(readQuestion(candidate,scope),undefined);
 }
});

test('ambiguous visible choice labels fail closed even with distinct IDs',async()=>{
 const vm=questionReview(async s=>receipt(s));
 const selection=vm.select(scope)!;
 for(const duplicate of ['Weekly notes',' weekly  NOTES ','Weekly\nnotes','Ｗｅｅｋｌｙ notes','Week\u200bly notes']) {
   const ambiguous={...q,choices:[{id:'one',label:'Weekly notes'},{id:'two',label:duplicate}]};
   assert.equal(readQuestion(ambiguous,scope),undefined);
   assert.equal(vm.install(selection,ambiguous),false);
   vm.edit('two');assert.equal(vm.review(),false);assert.equal(await vm.confirm(),false);
 }
});

test('explicit typed review and confirmation submit only once; cancellation is inert',async()=>{
 const sent: Submission[] = [];
 const vm=questionReview(async s=>{sent.push(s);return receipt(s);});
 assert.equal(vm.install(vm.select(scope)!,q),true);
 assert.equal(await vm.confirm(),false);
 vm.edit('other');assert.equal(vm.review(),false);
 vm.edit('one');assert.equal(vm.review(),true);
 assert.equal(vm.cancel(),true);assert.equal(sent.length,0);
 assert.equal(vm.read().draft,'one');
 assert.equal(vm.review(),true);
 assert.equal(await vm.confirm(),true);assert.equal(await vm.confirm(),false);
 assert.deepEqual(sent,[{...scope,id:'q-1',revision:'1',answer:{kind:'choice',choiceId:'one'}}]);
 assert.equal(vm.read().mode,'recorded');
 assert.equal(vm.install(vm.select(scope)!,q),false);
});

test('same-revision content drift clears review; late reads and lower revisions cannot install',()=>{
 const vm=questionReview(async s=>receipt(s));
 const old=vm.select(scope)!;
 const current=vm.select(scope)!;
 assert.equal(vm.install(old,q),false);
 assert.equal(vm.install(current,{...q,revision:'2'}),true);
 vm.edit('one');vm.review();
 assert.equal(vm.install(current,q),false);assert.equal(vm.read().mode,'review');
 assert.equal(vm.install(current,{...q,revision:'2',prompt:'Changed'}),false);
 assert.equal(vm.read().mode,'empty');
 assert.equal(vm.read().draft,'');
 assert.equal(vm.install(current,{...q,revision:'3'}),true);
});

test('changed workspace and task clear reviewed draft, disconnect requires fresh read and never queues',async()=>{
 const sent: Submission[]=[];
 const vm=questionReview(async s=>{sent.push(s);return receipt(s);});
 for(const target of [scope,{...scope,workspace:'fixture-b'},{...scope,task:'task-2'}]) {
   const selection=vm.select(target)!;
   assert.equal(vm.read().mode,'empty');assert.equal(vm.read().draft,'');
   assert.equal(vm.install(selection,{...q,...target}),true);
   vm.edit('one');vm.review();
 }
 vm.setOnline(false);assert.equal(await vm.confirm(),false);
 vm.setOnline(true);assert.equal(vm.read().mode,'empty');assert.deepEqual(sent,[]);
});

test('a held result after switching away and back is retired; same attempted revision stays blocked',async()=>{
 let resolve: (result: unknown)=>void = ()=>{};
 let sent: Submission | undefined;
 const vm=questionReview(s=>{sent=s;return new Promise(done=>{resolve=done;});});
 vm.install(vm.select(scope)!,q);vm.edit('one');vm.review();
 const request=vm.confirm();
 assert.equal(vm.read().mode,'sending');assert.equal(await vm.confirm(),false);
 vm.select({...scope,workspace:'fixture-b'});
 const current=vm.select(scope)!;
 assert.equal(vm.install(current,q),false);
 vm.install(current,{...q,revision:'2'});vm.edit('two');
 resolve(receipt(sent!));assert.equal(await request,false);
 assert.equal(vm.read().draft,'two');assert.equal(vm.read().question?.revision,'2');
});

test('text review snapshots normalized answer and a mismatched reply never records it',async()=>{
 let sent: Submission | undefined;
 const vm=questionReview(async s=>{sent=s;return {...receipt(s),task:'foreign'};});
 const snapshot={...q,kind:'text'};
 vm.install(vm.select(scope)!,snapshot);
 vm.edit(' \r\n ');assert.equal(vm.review(),false);
 vm.edit('  fictional answer  ');assert.equal(vm.review(),true);
 vm.edit('cannot change during review');
 assert.equal(await vm.confirm(),true);
 assert.deepEqual(sent?.answer,{kind:'text',text:'fictional answer'});
 assert.equal(vm.read().mode,'unconfirmed');
 assert.equal(vm.install(vm.select(scope)!,snapshot),false);
});

test('held rejection never retries and retired rejection never rewrites current view',async()=>{
 let reject: (error: unknown)=>void=()=>{};
 const vm=questionReview(()=>new Promise((_ok,no)=>{reject=no;}));
 vm.install(vm.select(scope)!,q);vm.edit('one');vm.review();
 const first=vm.confirm();reject(Error('fixture lost'));assert.equal(await first,true);
 assert.equal(vm.read().mode,'unconfirmed');assert.equal(await vm.confirm(),false);
 vm.install(vm.select(scope)!,{...q,revision:'2'});vm.edit('one');vm.review();
 const second=vm.confirm();
 const other={...scope,task:'task-2'};
 vm.install(vm.select(other)!,{...q,...other});reject(Error('retired'));
 assert.equal(await second,false);assert.equal(vm.read().mode,'edit');
});
