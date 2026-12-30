import {validateReport} from '../usage-history-workflow/shape.ts';

export const CSV_HEADER='record,provider,state,window_start,window_end,as_of,metric,unit,value';
const realized=['count','included','prepaid','risk','reported'] as const;
const reservation=['count','included','prepaid','maximum'] as const;
const wallet=['balance','held','available'] as const;
const allowance=['included_limit','included_used','included_held','prepaid_limit','prepaid_used','prepaid_held'] as const;
const fail=()=>{throw Error('Unavailable');};

function cell(value:unknown){
  if(typeof value!=='string'||!/^(?:[A-Za-z0-9][A-Za-z0-9 _:+.-]{0,63})?$/u.test(value)||/[\r\n]/u.test(value))return fail();
  return value;
}
function decimal(value:unknown){if(typeof value!=='string'||!/^(0|[1-9][0-9]{0,41})(?![\s\S])/u.test(value))return fail();return value;}
export function usageCsv(input:unknown,start:string,end:string){
  const report=validateReport(input,start,end),asOf=cell(report.asOf);
  const rows:string[]=[];
  function add(kind:string,provider:string,state:string,from:string,to:string,keys:readonly string[],data:Record<string,unknown>){
    for(const key of keys)rows.push([kind,provider,state,from,to,asOf,key,key==='count'?'count':'micro_usd',decimal(data[key])].map(cell).join(','));
  }
  for(const row of report.realized as Record<string,unknown>[])add('realized',cell(row.provider),'',start,end,realized,row);
  for(const row of report.reservations as Record<string,unknown>[])add('reservation',cell(row.provider),cell(row.state),start,end,reservation,row);
  add('total','','realized',start,end,realized,report.realizedTotal as Record<string,unknown>);
  add('total','','held',start,end,reservation,report.heldTotal as Record<string,unknown>);
  add('total','','unknown',start,end,reservation,report.unknownTotal as Record<string,unknown>);
  add('wallet','','','','',wallet,report.wallet as Record<string,unknown>);
  for(const row of report.allowances as Record<string,unknown>[])add('allowance','',cell(row.kind),cell(row.starts),cell(row.ends),allowance,row);
  const body=CSV_HEADER+'\r\n'+rows.join('\r\n')+'\r\n';
  if(rows.length>1000||Buffer.byteLength(body)>200000)return fail();
  return {start,end,asOf,rows:rows.length,body};
}
