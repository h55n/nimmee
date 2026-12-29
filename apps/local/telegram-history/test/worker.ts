import { openTelegramHistoryCache } from '../index.ts';
import { openHistoryDatabase,transaction } from '../storage.ts';
import { scope,message,deletion,harness } from './fixture.ts';
const [path,operation]=process.argv.slice(2);
if(operation==='abort'){
 const db=openHistoryDatabase(path,'open-existing');
 process.stdout.write('ready\n');
 process.stdin.once('data',()=>{
   transaction(db,true,()=>{
     db.prepare("UPDATE main.telegram_history SET body='uncommitted change' WHERE message_id='msg1'").run();
     process.exit(0);
   });
 });
}else{
 const store=openTelegramHistoryCache(path,'open-existing',harness().deps);
 process.stdout.write('ready\n');
 process.stdin.once('data',()=>{
   const result=store.ingest(scope,operation==='delete'?deletion():message('msg1',{sourceRevision:3,body:'later edit'}));
   if(operation==='lost'){if(result.status!=='stored')process.exit(3);process.exit(0);}
   process.stdout.write(JSON.stringify(result)+'\n');
   store.close();
 });
}
