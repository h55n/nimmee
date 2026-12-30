import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {startUsageExport} from './server.ts';
import {runExportBrowser} from './browser.mjs';

const token=randomBytes(32).toString('hex');let reads=0;
const amount='9007199254740993';
const report=(start,end)=>({start,end,asOf:'2027-02-02',realized:[{provider:'Synthetic',count:'1',included:amount,prepaid:'0',risk:'0',reported:amount}],reservations:[{provider:'Synthetic secondary',state:'held',count:'1',included:'20',prepaid:'0',maximum:'20'},{provider:'Synthetic',state:'unknown',count:'1',included:'30',prepaid:'0',maximum:'30'}],wallet:{balance:'0',held:'0',available:'0'},allowances:[{kind:'week',starts:'2027-02-01 00:00:00+00',ends:'2027-02-08 00:00:00+00',included_limit:'999999999999999999',included_used:amount,included_held:'50',prepaid_limit:'0',prepaid_used:'0',prepaid_held:'0'},{kind:'month',starts:'2027-02-01 00:00:00+00',ends:'2027-03-01 00:00:00+00',included_limit:'999999999999999999',included_used:amount,included_held:'50',prepaid_limit:'0',prepaid_used:'0',prepaid_held:'0'}],realizedTotal:{count:'1',included:amount,prepaid:'0',risk:'0',reported:amount},heldTotal:{count:'1',included:'20',prepaid:'0',maximum:'20'},unknownTotal:{count:'1',included:'30',prepaid:'0',maximum:'30'}});
const peer=createServer((req,res)=>{try{const p=new URL(req.url,'http://127.0.0.1');assert.equal(req.method,'GET');assert.equal(req.headers.cookie,'fixture_session='+token);assert.equal(p.pathname,'/report');assert.deepEqual([...p.searchParams.keys()],['start','end']);reads++;const body=JSON.stringify(report(p.searchParams.get('start'),p.searchParams.get('end')));res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)});res.end(body);}catch{res.writeHead(403);res.end();}});
await new Promise((resolve,reject)=>{peer.once('error',reject);peer.listen(0,'127.0.0.1',resolve);});
const host=await startUsageExport({usage:{url:'http://127.0.0.1:'+peer.address().port,token},authority:()=>({generation:'one',canReadUsage:true})});
try{await runExportBrowser({url:host.url,session:host.session},{expectedAmount:amount,start:'2027-01-25',end:'2027-02-03'});assert.ok(reads>=2);console.log('Actual sandboxed browser through composed export facade with independent synthetic native peer:',{nativeReads:reads});}
finally{await host.close();await new Promise(resolve=>{peer.close(resolve);peer.closeAllConnections();});}
