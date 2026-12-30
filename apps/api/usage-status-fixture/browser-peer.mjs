import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {startUsageStatus} from './server.ts';
import {runStatusBrowser} from './browser.mjs';

const token=randomBytes(32).toString('hex');let reads=0;
const amount='9007199254740993';
const total=(BigInt(amount)+42n).toString();
const realizedRow=(provider,reported)=>({provider,count:'1',included:reported,prepaid:'0',risk:'0',reported});
const reservationRow=(provider,state,maximum)=>({provider,state,count:'1',included:maximum,prepaid:'0',maximum});
const window=(kind,ends)=>({kind,starts:'2027-02-01 00:00:00+00',ends,included_limit:'999999999999999999',included_used:total,included_held:'64',prepaid_limit:'0',prepaid_used:'0',prepaid_held:'0'});
const report=(start,end)=>({start,end,asOf:'2027-02-02',realized:[realizedRow('Synthetic',amount),realizedRow('Synthetic secondary','42')],reservations:[reservationRow('Synthetic','held','20'),reservationRow('Synthetic','unknown','30'),reservationRow('Synthetic secondary','held','5'),reservationRow('Synthetic secondary','unknown','9')],wallet:{balance:'0',held:'0',available:'0'},allowances:[window('month','2027-03-01 00:00:00+00'),window('week','2027-02-08 00:00:00+00')],realizedTotal:{count:'2',included:total,prepaid:'0',risk:'0',reported:total},heldTotal:{count:'2',included:'25',prepaid:'0',maximum:'25'},unknownTotal:{count:'2',included:'39',prepaid:'0',maximum:'39'}});
const peer=createServer((req,res)=>{try{const p=new URL(req.url,'http://127.0.0.1');assert.equal(req.method,'GET');assert.equal(req.headers.cookie,'fixture_session='+token);assert.equal(p.pathname,'/report');assert.deepEqual([...p.searchParams.keys()],['start','end']);reads++;const body=JSON.stringify(report(p.searchParams.get('start'),p.searchParams.get('end')));res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)});res.end(body);}catch{res.writeHead(403);res.end();}});
await new Promise((resolve,reject)=>{peer.once('error',reject);peer.listen(0,'127.0.0.1',resolve);});
const host=await startUsageStatus({usage:{url:'http://127.0.0.1:'+peer.address().port,token},authority:()=>({generation:'one',canReadUsage:true})});
try{await runStatusBrowser({url:host.url,session:host.session},{expectedAmount:amount,start:'2027-02-01',end:'2027-02-03'});assert.ok(reads>=2);console.log('Actual sandboxed browser through composed usage status facade with independent synthetic native peer:',{nativeReads:reads});}
finally{await host.close();await new Promise(resolve=>{peer.close(resolve);peer.closeAllConnections();});}
