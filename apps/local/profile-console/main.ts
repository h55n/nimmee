import {userInfo} from 'node:os';
import {createInterface} from 'node:readline/promises';
import {runConsole} from './console.ts';

if (!process.stdin.isTTY || !process.stdout.isTTY || process.argv.length!==2) {
  process.stderr.write('Open the profile console in an interactive terminal without arguments.\n');
  process.exitCode=1;
} else {
  const terminal=createInterface({input:process.stdin,output:process.stdout,historySize:0});
  const stop=new AbortController();
  terminal.once('close',()=>stop.abort());
  terminal.once('SIGINT',()=>terminal.close());
  try {
    await runConsole(userInfo().homedir,{
      ask:prompt=>terminal.question(prompt,{signal:stop.signal}),
      print:text=>process.stdout.write(text+'\n')
    });
  } catch {
    if (!stop.signal.aborted) {
      process.stderr.write('Unable to continue. Check your local profile folder and input, then reopen to verify saved revisions.\n');
      process.exitCode=1;
    }
  } finally {terminal.close();}
}
