import {runConsole} from "./console.ts";
process.exitCode=await runConsole(process.argv.slice(2),process.stdin,process.stdout,point=>{
  if(point==="after_dispatch_intent")process.exit(87);
});
