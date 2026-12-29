import {connect,e1,e2,step} from "./fixture.ts";
const [path,worker,mode]=process.argv.slice(2);
if(!path||!["a","b"].includes(worker)||!["claim","lost-result","lost-checkpoint"].includes(mode)) throw new Error("invalid_fixture");
const {db,authority:a}=connect(path,()=>100);
try {
  const l=a.claim(worker==="a"?e1:e2,step.run,step.step,step.dispatch);
  if(mode==="lost-result") process.exit(37);
  if(mode==="lost-checkpoint"){a.complete(l,"checkpoint-1");process.exit(38);}
  process.stdout.write(JSON.stringify({ok:true,lease:l})+"\n");
}catch(e){
  process.stdout.write(JSON.stringify({ok:false,reason:(e as Error).message})+"\n");
}
finally{db.close()}
