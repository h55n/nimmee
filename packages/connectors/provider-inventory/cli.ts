import { inspectProviders, type InventoryResult } from './index.ts';

function run(args: readonly string[]): InventoryResult {
  if (args.length > 64) return {kind:'invalid-request'};
  let consent = false;
  let host: string | undefined;
  const roots: string[] = [];
  const providers: string[] = [];
  const custom: Record<string,string> = Object.create(null);
  for (let i=0;i<args.length;i++) {
    const flag=args[i];
    if (flag==='--consent' && !consent) { consent=true; continue; }
    if (flag==='--host' && host===undefined && i+1<args.length) { host=args[++i]; continue; }
    if (flag==='--root' && i+1<args.length) { roots.push(args[++i]); continue; }
    if (flag==='--provider' && i+1<args.length) { providers.push(args[++i]); continue; }
    if (flag==='--custom' && i+2<args.length && !Object.hasOwn(custom,args[i+1])) {
      const id=args[++i];
      custom[id]=args[++i];
      continue;
    }
    return {kind:'invalid-request'};
  }
  return inspectProviders({host,consent,roots},{providers,custom});
}
const result=run(process.argv.slice(2));
process.stdout.write(JSON.stringify(result)+'\n');
process.exitCode=result.kind==='inventory' ? 0 : 2;
