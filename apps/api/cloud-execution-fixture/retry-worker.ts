import {openRecoveryPass} from './recover.ts';
import {startCloudExecutionFixture,type FixtureOptions} from './server.ts';

export async function startRetryRecoveryWorker(options:FixtureOptions){
  const host=await startCloudExecutionFixture(options);
  try{
    const pass=await openRecoveryPass(host);
    return {...pass,close:host.close};
  }catch(error){
    await host.close();
    throw error;
  }
}
