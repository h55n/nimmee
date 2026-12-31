import {recoverRetries} from './recover.ts';
import {startCloudExecutionFixture,type FixtureOptions} from './server.ts';

export async function startRetryRecoveryWorker(options:FixtureOptions){
  const host=await startCloudExecutionFixture(options);
  let cursor:string|null=null;
  let running=false;
  async function sweep(){
    if(running)throw Error('Recovery already running');
    running=true;
    const totals={settled:0,replayed:0,pending:0};
    try{
      for(let page=0;page<5;page++){
        const result=await recoverRetries(host,cursor);
        totals.settled+=result.settled;
        totals.replayed+=result.replayed;
        totals.pending+=result.pending;
        cursor=result.cursor;
        if(!cursor)break;
      }
      return {...totals,more:cursor!==null};
    }catch(error){
      cursor=null;
      throw error;
    }finally{running=false;}
  }
  try{
    const initial=await sweep();
    return {initial,sweep,close:host.close};
  }catch(error){
    await host.close();
    throw error;
  }
}
