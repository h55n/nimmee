import { openMailDraftStore } from '../index.ts';
import { openDraftDatabase, transaction } from '../storage.ts';
import { owner, content } from './fixture.ts';
const [path,op,key]=process.argv.slice(2);
if(op==='abort'){
  const db=openDraftDatabase(path,'open-existing');
  process.stdout.write('ready\n');
  process.stdin.once('data',()=>{
    transaction(db,true,()=>{
      db.prepare("UPDATE main.mail_draft SET content=? WHERE draft_id='draft1'").run(JSON.stringify({...content,body:'uncommitted mutation'}));
      process.exit(0);
    });
  });
}else{
  const store=openMailDraftStore(path,'open-existing');
  process.stdout.write('ready\n');
  process.stdin.once('data',()=>{
    const result=store.drafts.edit(owner,{id:'draft1',key,expectedRevision:1,content:{...content,body:'edit '+key}});
    if(op==='lost') {if(result.status!=='saved')process.exit(3);process.exit(0);}
    process.stdout.write(JSON.stringify(result)+'\n');
    store.close();
  });
}
