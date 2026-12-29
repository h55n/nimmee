import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {runConsole} from './console.ts';

const home=()=>mkdtempSync(join(tmpdir(),'nimmee-local-console-'));
const database=(root:string)=>join(root,'.nimmee-local-profiles','profiles.sqlite');
const seed=['new','Notes','Summarize notes','save','confirm'];
async function run(root:string,answers:string[],beforeConfirm?:()=>Promise<void>){
  const lines:string[]=[];
  let next=0;
  await runConsole(root,{
    print:text=>lines.push(text),
    async ask(prompt){
      if (next===answers.length) return 'quit';
      const reply=answers[next++];
      if (reply!=='confirm') return reply;
      const challenge=/^Type ([a-f0-9]{8}) to save this exact profile/.exec(prompt);
      assert.ok(challenge);
      await beforeConfirm?.();
      return challenge[1];
    }
  });
  assert.equal(next,answers.length);
  return lines.join('\n');
}
function counts(root:string){
  const db=new DatabaseSync(database(root),{readOnly:true});
  try {
    return ['agent','version','receipt'].map(table=>db.prepare('SELECT count(*) AS n FROM '+table).get()?.n);
  } finally {db.close();}
}

test('create from a role, revise each field, inspect immutable history and reopen',async()=>{
  const root=home();
  assert.match(await run(root,seed),/Saved revision 1/);
  const output=await run(root,['edit','1','1','Briefs','2','Write briefs','3','Use Hindi','4','leaf','5','#AAFF12','6','linen','7','mentions','save','confirm']);
  assert.match(output,/Saved revision 2/);
  const current=await run(root,['view','1']);
  for(const expected of ['Briefs','Write briefs','Use Hindi','leaf','#aaff12','linen','mentions'])assert.ok(current.includes(expected));
  const history=await run(root,['history','1']);
  assert.match(history,/Revision 1[\s\S]*Summarize notes[\s\S]*Revision 2[\s\S]*Use Hindi/);
  assert.deepEqual(counts(root),[1,2,2]);
});

test('cancel, wrong confirmation, invalid settings and unchanged edits do not write',async()=>{
  const root=home();
  await run(root,['new','Cancelled','Role','cancel','new','Denied','Role','save','wrong']);
  assert.deepEqual(counts(root),[0,0,0]);
  await run(root,seed);
  const result=await run(root,['edit','1','5','red','save','edit','1','3','Scratch','cancel']);
  assert.match(result,/Invalid value/);
  assert.match(result,/No changes/);
  assert.doesNotMatch(await run(root,['view','1']),/Scratch/);
  assert.deepEqual(counts(root),[1,1,1]);
});

test('another editor committing during confirmation invalidates the reviewed version',async()=>{
  const root=home();
  await run(root,seed);
  const loser=await run(root,['edit','1','1','Old','save','confirm'],async()=>{
    await run(root,['edit','1','1','Fresh','save','confirm']);
  });
  assert.match(loser,/changed elsewhere/);
  assert.match(await run(root,['view','1']),/Fresh/);
  assert.deepEqual(counts(root),[1,2,2]);
});

test('a foreign store is refused intact and redirected input cannot open a console',async()=>{
  const root=home();
  mkdirSync(join(root,'.nimmee-local-profiles'),{mode:0o700});
  writeFileSync(database(root),'foreign content');
  await assert.rejects(run(root,seed));
  assert.equal(readFileSync(database(root),'utf8'),'foreign content');
  const child=spawnSync(process.execPath,[fileURLToPath(new URL('./main.ts',import.meta.url))],
    {input:'new\n',encoding:'utf8',timeout:10000});
  assert.equal(child.status,1);
  assert.match(child.stderr,/interactive terminal/);
});

test('bounded navigation, literal terminal text and separate local homes',async()=>{
  const root=home();
  const inputs=Array.from({length:13},(_,i)=>['new','Agent '+i+'\u202e','Task','save','confirm']).flat();
  await run(root,inputs);
  const page=await run(root,['view','next','1']);
  assert.equal(page.includes('\u202e'),false);
  assert.ok(page.includes('\\u202e'));
  assert.match(page,/instructions "Task"/);
  assert.match(await run(home(),['view']),/No saved profiles/);
  assert.deepEqual(counts(root),[13,13,13]);
});
test('a revision change before the next preview returns to the menu',async()=>{
  const root=home();
  await run(root,seed);
  const answers=['edit','1','1','Older','view','1','quit'];
  const output:string[]=[];
  await runConsole(root,{
    print:text=>output.push(text),
    async ask(){
      const answer=answers.shift();
      assert.ok(answer);
      if(answer==='Older') await run(root,['edit','1','1','Newer','save','confirm']);
      return answer;
    }
  });
  assert.match(output.join(' '),/changed elsewhere.*Newer/);
  assert.deepEqual(counts(root),[1,2,2]);
});
