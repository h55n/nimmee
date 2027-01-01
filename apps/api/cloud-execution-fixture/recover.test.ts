import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { test, type TestContext } from 'node:test';
import { openRecoveryPass, recoverPending, recoverRetries } from './recover.ts';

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

const recoveryCursor = (page: number) => page.toString(16).padStart(64, '0');
const recoveryHistory = (page: number) => retryHistory(page === 1 ? null : recoveryCursor(page - 1));

function recoveryRows(page: number) {
  return Array.from({length: 20}, (_, index) => retryRow(1000 - (page - 1) * 20 - index, 'waiting'));
}

const emptyRecovery = {settled: 0, pending: 0, replayed: 0};

test('continues past five startup pages and bounds each recovery phase', async t => {
  const first = {...recoveryRows(1)[0], status: 'reconciling'};
  const sixth = {...recoveryRows(6)[0], status: 'reconciling'};
  const twentySixth = {...recoveryRows(26)[0], status: 'reconciling'};
  const pageRows = new Map([[1, first], [6, sixth], [26, twentySixth]]);
  let page = 0;
  const {host, requests} = await peer(t, (res, index) => {
    if (index === 1) {
      res.statusCode = 409;
      res.end(JSON.stringify({code: 'conflict'}));
    } else if (index === 7 || index === 28) {
      res.end(JSON.stringify({state: 'settled', replay: index === 28}));
    } else {
      page++;
      const rows = recoveryRows(page);
      const candidate = pageRows.get(page);
      if (candidate) rows[0] = candidate;
      res.end(JSON.stringify({rows, next: page === 31 ? null : recoveryCursor(page)}));
    }
  });

  const pass = await openRecoveryPass(host);
  assert.deepEqual(pass.initial, {...emptyRecovery, pending: 1, more: true});
  assert.deepEqual(pass.startup, {...emptyRecovery, pending: 1, settled: 1, more: true});
  assert.deepEqual(requests, [recoveryHistory(1), retryReconcile(first.child),
    ...Array.from({length: 5}, (_, i) => recoveryHistory(i + 2)), retryReconcile(sixth.child),
    ...Array.from({length: 19}, (_, i) => recoveryHistory(i + 7))]);

  assert.deepEqual(await pass.sweep(), {...emptyRecovery, replayed: 1, more: true});
  assert.deepEqual(requests.slice(27), [recoveryHistory(26), retryReconcile(twentySixth.child),
    ...Array.from({length: 4}, (_, i) => recoveryHistory(i + 27))]);
  assert.deepEqual(await pass.sweep(), {...emptyRecovery, more: false});
  assert.deepEqual(requests.slice(33), [recoveryHistory(31)]);
});

for (const failure of ['history denial', 'reconciliation denial', 'cursor reuse', 'row overlap']) {
  test(`stops startup recovery on ${failure} after the first five pages`, async t => {
    const prior = recoveryRows(5);
    const current = recoveryRows(6);
    current[0] = {...current[0], status: 'reconciling'};
    if (failure === 'row overlap') current[0] = {...current[0], child: prior[19].child};
    const {host, requests} = await peer(t, (res, index) => {
      const page = index + 1;
      if ((page === 6 && failure === 'history denial') || page === 7) {
        res.statusCode = 403;
        res.end(JSON.stringify({code: 'unavailable'}));
        return;
      }
      const rows = page === 5 ? prior : page === 6 ? current : recoveryRows(page);
      const next = recoveryCursor(page === 6 && failure === 'cursor reuse' ? 1 : page);
      res.end(JSON.stringify({rows, next}));
    });

    await assert.rejects(openRecoveryPass(host));
    const expected = Array.from({length: 6}, (_, i) => recoveryHistory(i + 1));
    if (failure === 'reconciliation denial') expected.push(retryReconcile(current[0].child));
    assert.deepEqual(requests, expected);
  });
}

test('manual continuation stays with its opening peer and discards a denied cursor',async t=>{
  const original=await peer(t,(res,index)=>{
    if(index===25){
      res.statusCode=403;
      res.end(JSON.stringify({code:'unavailable'}));
      return;
    }
    res.end(JSON.stringify(index<25
      ? {rows:recoveryRows(index+1),next:recoveryCursor(index+1)}
      : {rows:[],next:null}));
  });
  const replacement=await peer(t,res=>res.end(JSON.stringify({rows:[],next:null})));
  const input={...original.host};
  const pass=await openRecoveryPass(input);
  assert.equal(pass.startup.more,true);
  Object.assign(input,replacement.host);
  await assert.rejects(pass.sweep(),/Recovery unavailable/);
  assert.deepEqual(await pass.sweep(),{...emptyRecovery,more:false});
  assert.deepEqual(original.requests.slice(25),[recoveryHistory(26),recoveryHistory(1)]);
  assert.deepEqual(replacement.requests,[]);
});
