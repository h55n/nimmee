import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { test, type TestContext } from 'node:test';
import { recoverPending, recoverRetries } from './recover.ts';

const row = (status = 'reconciling', day = 20) => ({
  run: randomUUID(), status, due: `2027-02-${String(day).padStart(2, "0")}T00:00:00.000000Z`
});
const history = 'POST /fixture/history {"cursor":null,"limit":20}';
const reconcile = (run: string) => 'POST /fixture/reconcile ' + JSON.stringify({run});

async function peer(t: TestContext, reply: (res: ServerResponse, index: number) => void) {
  const session = randomBytes(32).toString('hex');
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    req.setEncoding('utf8');
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.equal(req.headers.origin, url);
    assert.ok(req.headers['x-nimmee-fixture-session'] === session);
    assert.equal(req.headers['content-type'], 'application/json; charset=utf-8');
    requests.push(`${req.method} ${req.url} ${body}`);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    reply(res, requests.length - 1);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  return {host: {url, session}, requests};
}

test('recovers one page, skips other statuses and continues after conflict', async t => {
  const [first, second, third] = [row(), row('reconciling', 18), row('reconciling', 16)];
  const rows = [first, row('queued', 19), second, row('settled', 17), third, ...Array.from({length: 15}, (_, i) => row('leased', 15 - i))];
  const {host, requests} = await peer(t, (res, index) => {
    if (index === 0) {
      res.end(JSON.stringify({rows, next: randomBytes(32).toString('hex')}));
    } else if (index === 2) {
      res.statusCode = 409;
      res.end(JSON.stringify({code: 'conflict'}));
    } else {
      res.end(JSON.stringify({state: 'settled', replay: index === 3}));
    }
  });
  assert.deepEqual(await recoverPending(host), {settled: 1, replayed: 1, pending: 1, more: true});
  assert.deepEqual(requests, [history, reconcile(first.run), reconcile(second.run), reconcile(third.run)]);
});

test('validates the entire page before reconciliation', async t => {
  const first = row();
  for (const invalid of [{...first, due: row('queued', 19).due}, row('unknown', 19), {...row('queued', 19), run: 'invalid'}, {...row(), due: null}]) {
    const {host, requests} = await peer(t, res => {
      res.end(JSON.stringify({rows: [first, invalid], next: null}));
    });
    await assert.rejects(recoverPending(host));
    assert.deepEqual(requests, [history]);
  }
});

test('rejects redirects without following them', async t => {
  const {host, requests} = await peer(t, res => {
    res.writeHead(307, {location: '/redirect'});
    res.end(JSON.stringify({rows: [], next: null}));
  });
  await assert.rejects(recoverPending(host));
  assert.deepEqual(requests, [history]);
});

for (const failure of ['denied', 'malformed', 'lost']) {
  test(`stops without retry after ${failure} reconciliation response`, async t => {
    const first = row();
    const {host, requests} = await peer(t, (res, index) => {
      if (index === 0) {
        res.end(JSON.stringify({rows: [first, row('reconciling', 19)], next: null}));
      } else if (failure === 'lost') {
        res.destroy();
      } else if (failure === 'denied') {
        res.statusCode = 403;
        res.end(JSON.stringify({code: 'unavailable'}));
      } else {
        res.end(JSON.stringify({state: 'settled', replay: 'false'}));
      }
    });
    await assert.rejects(recoverPending(host));
    assert.deepEqual(requests, [history, reconcile(first.run)]);
  });
}

const retryRow=(id:number,status='reconciling')=>({
  child:'aaaaaaaa-0000-4000-8000-'+String(id).padStart(12,'0'),
  parent:'bbbbbbbb-0000-4000-8000-'+String(id).padStart(12,'0'),
  status
});
const retryHistory=(cursor:string|null=null)=>'POST /fixture/retryHistory '+JSON.stringify({cursor,limit:20});
const retryReconcile=(child:string)=>'POST /fixture/retryReconcile '+JSON.stringify({child});

test('recovers only reconciling retries and returns the next cursor',async t=>{
  const [first,second,third]=[retryRow(30),retryRow(27),retryRow(25)];
  const rows=[first,retryRow(29,'waiting'),retryRow(28,'unavailable'),second,retryRow(26,'settled'),third,
    ...Array.from({length:14},(_,i)=>retryRow(24-i,'leased'))];
  const cursor='1'.repeat(64),next='2'.repeat(64);
  const {host,requests}=await peer(t,(res,index)=>{
    if(index===0)res.end(JSON.stringify({rows,next}));
    else if(index===2){
      res.statusCode=409;
      res.end(JSON.stringify({code:'conflict'}));
    }else if(index===4)res.end(JSON.stringify({rows:[],next:null}));
    else res.end(JSON.stringify({state:'settled',replay:index===3}));
  });
  assert.deepEqual(await recoverRetries(host,cursor),{settled:1,replayed:1,pending:1,more:true,cursor:next});
  assert.deepEqual(requests,[retryHistory(cursor),retryReconcile(first.child),retryReconcile(second.child),retryReconcile(third.child)]);
  assert.deepEqual(await recoverRetries(host,next),{settled:0,replayed:0,pending:0,more:false,cursor:null});
  assert.equal(requests.at(-1),retryHistory(next));
});

test('validates the full retry page before reconciling any row',async t=>{
  const first=retryRow(20),second=retryRow(19);
  const invalidPages=[
    {rows:[first,first],next:null},
    {rows:[second,first],next:null},
    {rows:[first,{...second,parent:second.child}],next:null},
    {rows:[first,{...second,parent:'bad'}],next:null},
    {rows:[first,{...second,child:second.child.toUpperCase()}],next:null},
    {rows:[first,{...second,reason:'unexpected'}],next:null},
    {rows:[first,{...second,status:'unknown'}],next:null},
    {rows:[first],next:'0'.repeat(64)},
    {rows:[first],next:'Z'.repeat(64)},
    {rows:[first],next:null,total:1},
    {rows:Array.from({length:21},(_,i)=>retryRow(21-i)),next:null}
  ];
  for(const invalid of invalidPages){
    const {host,requests}=await peer(t,res=>res.end(JSON.stringify(invalid)));
    await assert.rejects(recoverRetries(host,'f'.repeat(64)+'\n'));
    assert.deepEqual(requests,[]);
    await assert.rejects(recoverRetries(host));
    assert.deepEqual(requests,[retryHistory()]);
  }
});

test('stops retry recovery when a reconciliation result is lost',async t=>{
  const first=retryRow(2);
  const {host,requests}=await peer(t,(res,index)=>{
    if(index===0)res.end(JSON.stringify({rows:[first,retryRow(1)],next:null}));
    else res.destroy();
  });
  await assert.rejects(recoverRetries(host));
  assert.deepEqual(requests,[retryHistory(),retryReconcile(first.child)]);
});
