import { openConnectorAccountMetadata } from '../index.ts';
import { openAccountDatabase,transaction } from '../storage.ts';
import { choose,scope,harness } from './fixture.ts';
const [path,operation,id,key]=process.argv.slice(2);
if(operation==='abort'){
 const db=openAccountDatabase(path,'open-existing');
 process.stdout.write('ready\n');
 process.stdin.once('data',()=>{
   transaction(db,true,()=>{
     db.prepare('UPDATE main.connector_directory SET revision=999').run();
     process.exit(0);
   });
 });
}else{
 const store=openConnectorAccountMetadata(path,'open-existing',harness().deps);
 process.stdout.write('ready\n');
 process.stdin.once('data',()=>{
   const result=store.select(scope,choose(id,1,key));
   if(operation==='lost'){if(result.status!=='selected')process.exit(3);process.exit(0);}
   process.stdout.write(JSON.stringify(result)+'\n');
   store.close();
 });
}
