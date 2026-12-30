const fail=()=>{throw new Error('Unavailable');};
export function exact(value:unknown,keys:readonly string[]):Record<string,unknown>{if(value===null||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype) return fail();const row=value as Record<string,unknown>;if(Object.keys(row).length!==keys.length||keys.some(k=>!Object.hasOwn(row,k)))return fail();return row;}
function integer(value:unknown):bigint{if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,41})(?![\s\S])/u.test(value))return fail();return BigInt(value);}
function day(value:unknown):number{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}(?![\s\S])/u.test(value))return fail();const date=new Date(value+'T00:00:00Z');if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value)return fail();return date.getTime();}
function stamp(value:unknown):number{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00(?![\s\S])/u.test(value))return fail();const d=day(value.slice(0,10));const n=Date.parse(value.replace(' ','T').replace(/\+00(?![\s\S])/u,'Z'));if(!Number.isFinite(n)||n<d||n>=d+86400000)return fail();return n;}
export function range(start:string,end:string){const delta=day(end)-day(start);if(delta<86400000||delta>93*86400000)return fail();}
const realizedKeys=['count','included','prepaid','risk','reported'];
const holdKeys=['count','included','prepaid','maximum'];
const providers=new Set(['Synthetic','Synthetic secondary']);
function list(v:unknown,limit:number):unknown[]{if(!Array.isArray(v)||v.length>limit)return fail();return v;}
function totals(rows:Record<string,unknown>[],keys:string[],v:unknown){const total=exact(v,keys);for(const k of keys)if(rows.reduce((n,row)=>n+integer(row[k]),0n)!==integer(total[k]))fail();}
export function validateReport(v:unknown,start:string,end:string):Record<string,unknown>{
  range(start,end);const d=exact(v,['start','end','asOf','realized','reservations','wallet','allowances','realizedTotal','heldTotal','unknownTotal']);
  if(d.start!==start||d.end!==end)fail();const clock=day(d.asOf);
  const seen=new Set<unknown>(),held=new Set<string>();
  const realized=list(d.realized,100).map(value=>{const row=exact(value,['provider',...realizedKeys]);if(typeof row.provider!=='string'||!providers.has(row.provider)||seen.has(row.provider)||integer(row.count)<=0n||integer(row.included)+integer(row.prepaid)+integer(row.risk)!==integer(row.reported))fail();seen.add(row.provider);return row;});
  const reservations=list(d.reservations,100).map(value=>{const row=exact(value,['provider','state',...holdKeys]);if(typeof row.provider!=='string'||!providers.has(row.provider)||(row.state!=='held'&&row.state!=='unknown')||held.has(row.provider+':'+row.state)||integer(row.count)<=0n||integer(row.included)+integer(row.prepaid)!==integer(row.maximum))fail();held.add(row.provider+':'+row.state);return row;});
  totals(realized,realizedKeys,d.realizedTotal);totals(reservations.filter(x=>x.state==='held'),holdKeys,d.heldTotal);totals(reservations.filter(x=>x.state==='unknown'),holdKeys,d.unknownTotal);
  const w=exact(d.wallet,['balance','held','available']);if(integer(w.held)+integer(w.available)!==integer(w.balance))fail();
  const windows=list(d.allowances,2), kinds=new Set<unknown>();if(windows.length!==2)fail();
  for(const value of windows){const row=exact(value,['kind','starts','ends','included_limit','included_used','included_held','prepaid_limit','prepaid_used','prepaid_held']);if((row.kind!=='week'&&row.kind!=='month')||kinds.has(row.kind))fail();kinds.add(row.kind);const a=stamp(row.starts),b=stamp(row.ends);if(a>clock||b<=clock)fail();for(const k of ['included','prepaid'])if(integer(row[k+'_used'])+integer(row[k+'_held'])>integer(row[k+'_limit']))fail();if(row.kind==='week'&&(new Date(a).getUTCDay()!==1||a!==day((row.starts as string).slice(0,10))||b-a!==7*86400000||['prepaid_limit','prepaid_used','prepaid_held'].some(k=>integer(row[k])!==0n)))fail();}
  return d;
}
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/u;
const statuses=new Set(['unavailable','leased','review','queued','settled','reconciling']);
export const HISTORY_LIMIT=20;
export function projectHistory(v:unknown){const page=exact(v,['rows','next']);const ids=new Set<string>();let preceding:string|undefined;const rows=list(page.rows,HISTORY_LIMIT).map(value=>{const row=exact(value,['run','status','due']);if(typeof row.run!=='string'||!uuid.test(row.run)||ids.has(row.run)||typeof row.status!=='string'||!statuses.has(row.status)||typeof row.due!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z(?![\s\S])/u.test(row.due))return fail();const d=day(row.due.slice(0,10)),n=Date.parse(row.due);if(!Number.isFinite(n)||n<d||n>=d+86400000||preceding!==undefined&&row.due>=preceding)return fail();preceding=row.due;ids.add(row.run);return {due:row.due,status:row.status};});if(page.next!==null&&(typeof page.next!=='string'||!/^[a-f0-9]{64}(?![\s\S])/u.test(page.next)||rows.length!==HISTORY_LIMIT))fail();return {rows,more:page.next!==null};}
