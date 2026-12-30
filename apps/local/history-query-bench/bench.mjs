import assert from 'node:assert/strict';
import {copyFileSync, chmodSync, mkdtempSync, readFileSync, writeFileSync, statSync, rmSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {performance} from 'node:perf_hooks';
import {LocalJournal} from '../src/journal.ts';

const source = new URL('../src/', import.meta.url);
const hash = value => createHash('sha256').update(value).digest('hex');
const now = () => 1798603200000;
const scope = {workspace:'bench-workspace',owner:'bench-owner',thread:'selected-room',agent:'selected-agent'};
const limit = 20;
const options = {selected:4096, unrelated:16384, samples:8, writes:2048, scopeOnly:0};
const bounds = {selected:[101,4096],unrelated:[0,32768],samples:[4,32],writes:[100,4096],'scope-only':[0,1]};
for (const arg of process.argv.slice(2)) {
  const match = /^--(selected|unrelated|samples|writes|scope-only)=([1-9]\d*|0)$/.exec(arg);
  assert.ok(match, 'use bounded --selected=N --unrelated=N --samples=N --writes=N --scope-only=0|1');
  const [,key,raw] = match;
  const n = Number(raw);
  assert.ok(Number.isSafeInteger(n) && n >= bounds[key][0] && n <= bounds[key][1], 'benchmark bound exceeded');
  options[key==='scope-only'?'scopeOnly':key] = n;
}
assert.ok(options.scopeOnly===0||options.selected*(options.selected+options.unrelated)<=500000,'scope-only quadratic diagnostic limited to small cohort');
const files = ['journal.ts','database.ts','fake-provider.ts'];
const original = readFileSync(new URL('journal.ts',source),'utf8');
const oldStats = 'FROM events e CROSS JOIN run r ON r.workspace=e.workspace AND r.id=e.run_id\n        WHERE e.workspace=? AND r.conversation=? AND r.agent=? GROUP BY r.id';
const newStats = 'FROM scoped r CROSS JOIN events e ON e.workspace=r.workspace AND e.run_id=r.id GROUP BY r.id';
function replaceExact(text,oldValue,newValue,count) {
  assert.equal(text.split(oldValue).length-1,count,'native source drift: review candidate substitutions');
  return text.replaceAll(oldValue,newValue);
}
const candidate = replaceExact(replaceExact(original,oldStats,newStats,1),
  'scope.workspace,scope.thread,scope.agent,scope.workspace,scope.thread,scope.agent,', 'scope.workspace,scope.thread,scope.agent,',3);
const dir = mkdtempSync(join(tmpdir(), 'nimmee-history-query-bench-'));
const indexes = [
  'CREATE INDEX bench_run_scope ON run(workspace,conversation,agent,id)',
  'CREATE INDEX bench_events_run ON events(workspace,run_id,seq)'
];
const variants = [
  {name:'baseline',candidate:false,indexed:false},
  {name:'scope-only',candidate:true,indexed:false},
  {name:'index-only',candidate:false,indexed:true},
  {name:'scope-and-index',candidate:true,indexed:true}
];
let CandidateJournal;
function open(file,variant=variants[0]) {
  const C = variant.candidate ? CandidateJournal : LocalJournal;
  return new C(file,scope.workspace,scope.owner,{now});
}
function withJournal(file,variant,fn) {
  const j = open(file,variant);
  try { return fn(j); } finally { j.close(); }
}
function inspect(file,fn) {
  const db = new DatabaseSync(file);
  try { return fn(db); } finally { db.close(); }
}
function checkpoint(file) {
  inspect(file,db=>{
    const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    assert.equal(row.busy,0);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  });
}
function installIndexes(file) { inspect(file,db=>db.exec(indexes.join(';'))); }
function clone(file,dest) { copyFileSync(file,dest); chmodSync(dest,0o600); }
function append(j,i,thread,agent,prefix) {
  const id = prefix+'-'+i;
  const row = j.create(thread,'key-'+id,{id,parts:[{kind:'text',text:'Synthetic literal '+id+'\nनमस्ते'}],mentions:[agent]});
  if (i%3===0) j.cancel(row.id,'cancel-'+id,row.version);
  return row;
}
function populate(j,count,thread,agent,prefix) {
  for(let i=1;i<=count;i++) append(j,i,thread,agent,prefix);
}
function measurement(fn) {
  const t=performance.now(); const value=fn(); return {ms:performance.now()-t,value};
}
function summary(values) {
  const sorted=[...values].sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  const p50=sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2;
  return {n:sorted.length,min:sorted[0],median:p50,p95:sorted[Math.ceil(sorted.length*.95)-1],max:sorted.at(-1)};
}
const same=(a,b)=>assert.equal(JSON.stringify(a),JSON.stringify(b),'byte-exact projection mismatch');
const errors=(fn,code)=>assert.throws(fn,error=>error?.code===code);
function pagePair(j,cursors=null) {
  return {history:j.runHistoryProjection(scope,cursors?.history??null,limit),
    directory:j.directoryMessagePage(scope,cursors?.directory??null)};
}
const cursorsOf=pair=>({history:pair.history.nextCursor,directory:pair.directory.nextCursor});
function evidence(file) {
  return inspect(file,db=>Object.fromEntries(['run','events','command_receipt','binding'].map(table=>[
    table,hash(JSON.stringify(db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()))])));
}
function comparableDatabases(seed,tag) {
  return variants.filter(v=>v.name!=='scope-only'||options.scopeOnly===1).map(v=>{
    const file=join(dir,tag+'-'+v.name+'.sqlite');
    clone(seed,file); if(v.indexed)installIndexes(file); checkpoint(file);
    return {...v,file};
  });
}
function coldPair(v,expected,cursors) {
  const before=performance.now();const j=open(v.file,v);
  try { const pair=pagePair(j,cursors); const elapsed=performance.now()-before;
    same(pair,expected);return elapsed;
  } finally { j.close(); }
}
function pairedRead(views,expected,cursors) {
  const results=Object.fromEntries(views.map(v=>[v.name,{cold:[],history:[],directory:[]}]));
  for(let i=0;i<options.samples;i++){
    const order=i%2===0?views:[...views].reverse();
    for(const v of order) results[v.name].cold.push(coldPair(v,expected,cursors));
  }
  const held=views.map(v=>({v,j:open(v.file,v)}));
  try{
    for(const {j} of held) for(let i=0;i<2;i++)same(pagePair(j,cursors),expected);
    for(let i=0;i<options.samples;i++){
      const order=i%2===0?held:[...held].reverse();
      for(const {v,j} of order){
        const h=measurement(()=>j.runHistoryProjection(scope,cursors?.history??null,limit));
        const d=measurement(()=>j.directoryMessagePage(scope,cursors?.directory??null));
        same(h.value,expected.history);same(d.value,expected.directory);
        results[v.name].history.push(h.ms);results[v.name].directory.push(d.ms);
      }
    }
  }finally{ for(const {j} of held)j.close(); }
  return Object.fromEntries(Object.entries(results).map(([name,metrics])=>[name,Object.fromEntries(
    Object.entries(metrics).map(([key,values])=>[key,{samples:values,...summary(values)}]))]));
}
function verifyAll(views,fn){
  for(const v of views){
    const before=evidence(v.file);withJournal(v.file,v,j=>fn(j,v));same(evidence(v.file),before);
  }
}
function writeCosts() {
  const rows=[];
  for(const [i,v] of [variants[0],variants[2],variants[2],variants[0]].entries()){
    const file=join(dir,'write-'+i+'.sqlite');
    withJournal(file,v,()=>{});if(v.indexed)installIndexes(file);
    const ms=withJournal(file,v,j=>measurement(()=>populate(j,options.writes,scope.thread,scope.agent,'write')).ms);
    checkpoint(file);
    const shape=inspect(file,db=>({
      runs:db.prepare('SELECT COUNT(*) AS n FROM run').get().n,
      events:db.prepare('SELECT COUNT(*) AS n FROM events').get().n,
      receipts:db.prepare('SELECT COUNT(*) AS n FROM command_receipt').get().n
    }));
    assert.deepEqual(shape,{runs:options.writes,events:options.writes+Math.floor(options.writes/3),receipts:options.writes+Math.floor(options.writes/3)});
    rows.push({variant:v.name,ms,bytes:statSync(file).size,shape});
  }
  return rows;
}
try {
  const scratch=join(dir,'candidate-code');mkdirSync(scratch);
  for(const filename of files){
    const text=filename==='journal.ts'?candidate:readFileSync(new URL(filename,source),'utf8');
    writeFileSync(join(scratch,filename),text,{mode:0o600});
  }
  ({LocalJournal:CandidateJournal}=await import(pathToFileURL(join(scratch,'journal.ts')).href));
  const seed=join(dir,'seed.sqlite');let earliest;
  withJournal(seed,variants[0],j=>{
    earliest=append(j,1,scope.thread,scope.agent,'selected');
    for(let i=2;i<=options.selected;i++)append(j,i,scope.thread,scope.agent,'selected');
    populate(j,options.unrelated,'unrelated-room',scope.agent,'other-room');
    append(j,1,scope.thread,'different-agent','other-agent');
  });
  checkpoint(seed);
  const first=withJournal(seed,variants[0],j=>pagePair(j));
  assert.equal(first.history.agent.total,options.selected);
  assert.equal(first.directory.messages.length,limit);
  assert.ok(first.history.nextCursor&&first.directory.nextCursor);
  const cursor=cursorsOf(first);
  const second=withJournal(seed,variants[0],j=>pagePair(j,cursor));
  const canonicalBoundary=(message)=>inspect(seed,db=>String(db.prepare(
    "SELECT e.seq FROM events e JOIN run r ON r.workspace=e.workspace AND r.id=e.run_id WHERE r.workspace=? AND r.conversation=? AND r.agent=? AND r.message=? AND e.kind='run.queued' AND e.version=1"
  ).get(scope.workspace,scope.thread,scope.agent,message).seq));
  const windows=[Math.floor(options.selected/2),limit+1].map(i=>{
    const beforeSeq=canonicalBoundary('selected-'+i);
    const saved={history:{...cursor.history,beforeSeq},directory:{...cursor.directory,beforeSeq}};
    return {saved,expected:withJournal(seed,variants[0],j=>pagePair(j,saved))};
  });
  assert.equal(windows.at(-1).expected.history.nextCursor,null);
  assert.equal(windows.at(-1).expected.directory.nextCursor,null);
  assert.equal(windows.at(-1).expected.directory.messages.at(-1).messageId,'selected-1');
  const views=comparableDatabases(seed,'read');
  verifyAll(views,j=>{
    same(pagePair(j),first);same(pagePair(j,cursor),second);
    for(const {saved,expected} of windows) same(pagePair(j,saved),expected);
    for(const field of ['owner','workspace']){
      errors(()=>j.runHistoryProjection({...scope,[field]:'other'}),'not_found');
      errors(()=>j.directoryMessagePage({...scope,[field]:'other'}),'not_found');
    }
  });
  const firstMetrics=pairedRead(views,first,null);
  const secondMetrics=pairedRead(views,second,cursor);
  withJournal(seed,variants[0],j=>append(j,options.selected+1,scope.thread,scope.agent,'selected'));
  checkpoint(seed);
  const appended=comparableDatabases(seed,'appended');
  verifyAll(appended,j=>{
    same(pagePair(j,cursor),second);
    if(options.selected===4096){
      errors(()=>j.runHistoryProjection(scope),'projection_unavailable');
      errors(()=>j.directoryMessagePage(scope),'projection_unavailable');
    }
  });
  withJournal(seed,variants[0],j=>j.cancel(earliest.id,'late-offpage-cancel',earliest.version));
  checkpoint(seed);
  const drift=comparableDatabases(seed,'drift');
  verifyAll(drift,j=>{
    errors(()=>j.runHistoryProjection(scope,cursor.history,limit),'version_conflict');
    errors(()=>j.directoryMessagePage(scope,cursor.directory),'version_conflict');
  });
  const writes=writeCosts();
  process.stdout.write(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,
    options,sourceHash:hash(original),candidateHash:hash(candidate),indexes,firstMetrics,secondMetrics,
    fileBytes:views.map(v=>({variant:v.name,bytes:statSync(v.file).size})),writes,
    correctness:{exactFirstAndSecondPage:true,exactMidAndTailWindow:true,foreignDenied:true,laterAppendExcluded:true,
      offPageCancellationInvalidatesBoth:true,unchangedReadEvidence:true},
    limits:'Connection-cold includes constructor and first pair, not OS cache eviction; warm individual native calls; single process paired alternating order, synthetic local WAL/FULL; no production SLA.'},null,2)+'\n');
}finally{rmSync(dir,{recursive:true,force:true});}
