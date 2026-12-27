import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachments,byteText,encoded,envelope,harness,part,privateEnvelope,privateRecord,record,scope } from './fixture.ts';
import type { AuthorizedPartRecord,BrokerReply,MailViewResult,ParsedPart } from '../index.ts';

function view(result:MailViewResult){
  assert.equal(result.status,'view');
  if(result.status!=='view')return assert.fail();
  return result;
}
test('actual 7bit canonical transfer, complete literal text and quote ranges, normalized recipients and inert attachment metadata',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  const h=harness(record(part(byteText('hello\r\n> one\r\n> two\r\nbye'))));
  const rendered=view(renderPlainMailView(scope,h.source));
  assert.equal(rendered.audience,'shared');
  assert.equal(rendered.renderAs,'textContent');assert.equal(rendered.body.renderAs,'textContent');
  assert.equal(rendered.body.text,'hello\n> one\n> two\nbye');
  assert.deepEqual(rendered.body.quoteRanges.map(r=>rendered.body.text.slice(r.start,r.end)),['> one\n> two\n']);
  assert.equal(rendered.body.quoteRangesLimited,false);
  assert.equal(rendered.envelope.from.address,'sender@example.test');
  assert.deepEqual(rendered.envelope.to,envelope.to);
  assert.deepEqual(rendered.envelope.cc,envelope.cc);
  assert.equal(rendered.envelope.sentAt,envelope.sentAt);
  assert.deepEqual(rendered.attachments,attachments);
  assert.ok(!Object.hasOwn(rendered.envelope,'bcc'));
  assert.ok(Object.isFrozen(rendered));assert.ok(Object.isFrozen(rendered.body));assert.ok(Object.isFrozen(rendered.envelope.to));
  assert.equal(h.calls,3);
});

test('actual UTF-8 8bit and base64, ASCII charset, and quoted-printable uppercase escaped UTF-8/hard/soft breaks',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  const text='नमस्ते café 🌱\r\n> quoted';
  const b64=encoded(text);
  assert.equal(view(renderPlainMailView(scope,harness(record(part(byteText(text),'8bit'))).source)).body.text,'नमस्ते café 🌱\n> quoted');
  assert.equal(view(renderPlainMailView(scope,harness(record(part(b64,'base64'))).source)).body.text,'नमस्ते café 🌱\n> quoted');
  const known=byteText('Euro =E2=82=AC=20=\r\nnext\r\n> caf=C3=A9=20\r\n');
  assert.equal(view(renderPlainMailView(scope,harness(record(part(known,'quoted-printable'))).source)).body.text,'Euro € next\n> café \n');
  const bom=part(byteText('\uFEFF🌱\r\n> quote'),'8bit');
  const bomView=view(renderPlainMailView(scope,harness(record(bom)).source));
  assert.equal(bomView.body.text,'\uFEFF🌱\n> quote');
  assert.deepEqual(bomView.body.quoteRanges.map(range=>bomView.body.text.slice(range.start,range.end)),['> quote']);
  const ascii=part(byteText('ASCII only\r\n123'),'7bit','us-ascii');
  assert.equal(view(renderPlainMailView(scope,harness(record(ascii)).source)).body.text,'ASCII only\n123');
  const wrapped='नमस्ते '.repeat(40)+'\r\nend';
  const wrappedBytes=encoded(wrapped);
  assert.ok(Buffer.from(wrappedBytes).includes(Buffer.from('\r\n')));
  assert.equal(view(renderPlainMailView(scope,harness(record(part(wrappedBytes,'base64'))).source)).body.text,wrapped.replace(/\r\n/g,'\n'));
  for(const type of ['7bit','8bit','base64','quoted-printable'] as const){
    assert.equal(view(renderPlainMailView(scope,harness(record(part(new Uint8Array(0),type))).source)).body.text,'');
  }
});

test('strict 7bit/8bit transfer framing and charset decoding reject malformed and disallowed control data',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  const cases:[ParsedPart,string][]=[
    [part(byteText('bad\nline')),'invalid-transfer'],[part(byteText('bad\rline')),'invalid-transfer'],
    [part(byteText('café'),'7bit'),'invalid-transfer'],[part(Uint8Array.of(0xc3,0x28),'8bit'),'invalid-text'],
    [part(Uint8Array.of(0xc0,0x80),'8bit'),'invalid-text'],[part(Uint8Array.of(0),'8bit'),'invalid-text'],
    [part(byteText('Euro €'),'8bit','us-ascii'),'invalid-text'],[part(byteText('a\u0085b'),'8bit'),'invalid-text'],
    [part(byteText('a'.repeat(999))),'too-large'],
  ];
  for(const [input,status] of cases)assert.deepEqual(renderPlainMailView(scope,harness(record(input)).source),{status});
  assert.equal(view(renderPlainMailView(scope,harness(record(part(byteText('x'.repeat(998))))).source)).body.text.length,998);
});

test('canonical base64 rejects malformed alphabet, padding, pad bits, whitespace and long physical lines',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  for(const raw of ['Zg','Zh==','Zg===','Z g==','Zg==\r\n\r\n','-_==','AA=A','====','Zg==\n']){
    assert.deepEqual(renderPlainMailView(scope,harness(record(part(byteText(raw),'base64'))).source),{status:'invalid-transfer'});
  }
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(byteText('A'.repeat(80)),'base64'))).source),{status:'too-large'});
  assert.equal(view(renderPlainMailView(scope,harness(record(part(byteText('Zg==\r\n'),'base64'))).source)).body.text,'f');
  const invalidBody=byteText(Buffer.from(Uint8Array.of(0xc3,0x28)).toString('base64'));
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(invalidBody,'base64'))).source),{status:'invalid-text'});
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(encoded('bare\nLF'),'base64'))).source),{status:'invalid-text'});
});

test('canonical quoted-printable rejects invalid and truncated soft/hex escapes, raw high octets and trailing literal whitespace',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  for(const raw of ['=a0','=G0','=A','unfinished=','unfinished=\r\n','literal \r\nnext','literal\t','=0D=0A','abc\rdef','raw café']){
    assert.deepEqual(renderPlainMailView(scope,harness(record(part(byteText(raw),'quoted-printable'))).source),{status:'invalid-transfer'});
  }
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(byteText('a'.repeat(77)),'quoted-printable'))).source),{status:'too-large'});
  assert.equal(view(renderPlainMailView(scope,harness(record(part(byteText('=20\r\nhello=\r\nworld=09'),'quoted-printable'))).source)).body.text,' \nhelloworld\t');
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(byteText('=FF'),'quoted-printable'))).source),{status:'invalid-text'});
});

test('transfer, decoded and line bounds fail closed before exposure; quote styling cap preserves full literal body',async()=>{
  const {renderPlainMailView,MAIL_VIEW_LIMITS}=await import('../index.ts');
  const oversized=new Uint8Array(MAIL_VIEW_LIMITS.transferBytes+1);
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(oversized))).source),{status:'too-large'});
  const fakeLength=class extends Uint8Array {get byteLength(){return 1;}};
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(new fakeLength(MAIL_VIEW_LIMITS.transferBytes+1)))).source),{status:'too-large'});
  assert.equal(view(renderPlainMailView(scope,harness(record(part(encoded('x'.repeat(MAIL_VIEW_LIMITS.decodedBytes)),'base64'))).source)).body.text.length,MAIL_VIEW_LIMITS.decodedBytes);
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(encoded('x'.repeat(MAIL_VIEW_LIMITS.decodedBytes+1)),'base64'))).source),{status:'too-large'});
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(byteText('\r\n'.repeat(MAIL_VIEW_LIMITS.lines+1))))).source),{status:'too-large'});
  assert.deepEqual(renderPlainMailView(scope,harness(record(part(byteText(('x'.repeat(76)+'\r\n').repeat(900)),'quoted-printable'))).source),{status:'too-large'});
  const raw='> quoted\r\nordinary\r\n'.repeat(MAIL_VIEW_LIMITS.quoteRanges+1);
  const result=view(renderPlainMailView(scope,harness(record(part(byteText(raw)))).source));
  assert.equal(result.body.quoteRanges.length,MAIL_VIEW_LIMITS.quoteRanges);
  assert.equal(result.body.quoteRangesLimited,true);
  assert.equal(result.body.text,raw.replace(/\r\n/g,'\n'));
});

test('HTML-looking plain text and external-looking URLs remain literal, not active markup or remote resources',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  const text='<img src="https://tracking.example.test/pixel">\r\n<script>not executable</script>\r\nhttps://example.test/path';
  const input={...record(part(byteText(text))),envelope:{...envelope,subject:'<b>Literal subject</b>'},
    attachments:[{attachmentId:'html1',name:'inert.html',mediaType:'text/html',sizeBytes:200}]};
  const h=harness(input);
  const result=view(renderPlainMailView(scope,h.source));
  assert.equal(result.body.text,text.replace(/\r\n/g,'\n'));
  assert.equal(result.envelope.subject,'<b>Literal subject</b>');
  assert.equal(result.renderAs,'textContent');
  assert.deepEqual(result.attachments,input.attachments);
  assert.ok(!Object.hasOwn(result.attachments[0],'url'));
  assert.equal(h.calls,3);
  const HTML={...record(),part:{...part(byteText('<img>')),contentType:'text/html'}} as unknown as AuthorizedPartRecord;
  assert.deepEqual(renderPlainMailView(scope,harness(HTML).source),{status:'unsupported-content'});
  const multipart={...record(),part:{...part(byteText('boundary')),contentType:'multipart/alternative'}} as unknown as AuthorizedPartRecord;
  assert.deepEqual(renderPlainMailView(scope,harness(multipart).source),{status:'unsupported-content'});
  const charset={...record(),part:{...part(byteText('body')),charset:'iso-8859-1'}} as unknown as AuthorizedPartRecord;
  assert.deepEqual(renderPlainMailView(scope,harness(charset).source),{status:'unsupported-charset'});
  const transfer={...record(),part:{...part(byteText('body')),transferEncoding:'binary'}} as unknown as AuthorizedPartRecord;
  assert.deepEqual(renderPlainMailView(scope,harness(transfer).source),{status:'unsupported-encoding'});
});

test('only verified current private owner gets Bcc; shared metadata containing Bcc fails without exposure',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  const owner=view(renderPlainMailView(scope,harness(privateRecord()).source));
  assert.equal(owner.audience,'private-owner');
  if(owner.audience==='private-owner')assert.deepEqual(owner.envelope.bcc,privateEnvelope.bcc);
  const illicit={...record(),envelope:privateEnvelope} as unknown as AuthorizedPartRecord;
  assert.deepEqual(renderPlainMailView(scope,harness(illicit).source),{status:'invalid-metadata'});
  const wrongOwner={...privateRecord(),audience:{kind:'private-owner',ownerActorId:'different'}} as AuthorizedPartRecord;
  assert.deepEqual(renderPlainMailView(scope,harness(wrongOwner).source),{status:'denied'});
  const shared=view(renderPlainMailView(scope,harness(record()).source));
  assert.ok(!JSON.stringify(shared).includes('hidden@example.test'));
});

test('malformed envelope and attachment metadata refuse raw URLs, file paths, bytes and hidden fields',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  const badAttachments=[
    [{...attachments[0],url:'https://never-fetch.example.test'}],[{...attachments[0],bytes:byteText('no')}],
    [{...attachments[0],name:'../private'}],[{...attachments[0],name:'C:\\file'}],[{...attachments[0],sizeBytes:-1}],
    [{...attachments[0],mediaType:'image/png;url=x'}],[attachments[0],attachments[0]],
    Array.from({length:33},(_,i)=>({...attachments[0],attachmentId:'att'+i})),
  ];
  for(const value of badAttachments)assert.deepEqual(renderPlainMailView(scope,harness({...record(),attachments:value} as unknown as AuthorizedPartRecord).source),{status:'invalid-metadata'});
  const badEnvelope=[{...envelope,subject:'Hello\r\nBcc:hidden@example.test'},
    {...envelope,from:{address:'Name <a@example.test>',displayName:null}},
    {...envelope,to:[{address:'a@example.test\n',displayName:null}]},
    {...envelope,sentAt:'2026-02-30T12:00:00.000Z'},
    {...envelope,from:{address:'a@example.test',displayName:'unsafe\nlabel'}},
    {...envelope,to:Array.from({length:64},(_,i)=>({address:'a'+i+'@example.test',displayName:null}))},
    {...envelope,rawHeader:'never inspect'}];
  for(const value of badEnvelope)assert.deepEqual(renderPlainMailView(scope,harness({...record(),envelope:value} as unknown as AuthorizedPartRecord).source),{status:'invalid-metadata'});
  const bounded={...record(),envelope:{...envelope,to:Array.from({length:63},(_,i)=>({address:'a'+i+'@example.test',displayName:null}))},
    attachments:Array.from({length:32},(_,i)=>({...attachments[0],attachmentId:'bounded'+i}))};
  const good=view(renderPlainMailView(scope,harness(bounded).source));
  assert.equal(good.envelope.to.length+good.envelope.cc.length,64);assert.equal(good.attachments.length,32);
  const tooManyPrivate={...privateRecord(),envelope:{...privateEnvelope,to:bounded.envelope.to}};
  assert.deepEqual(renderPlainMailView(scope,harness(tooManyPrivate).source),{status:'invalid-metadata'});
  const getterRecipients:unknown[]=[];
  Object.defineProperty(getterRecipients,'0',{enumerable:true,get(){throw new Error('must never invoke a recipient getter');}});
  const getter={...record(),envelope:{...envelope,to:getterRecipients}} as unknown as AuthorizedPartRecord;
  assert.deepEqual(renderPlainMailView(scope,harness(getter).source),{status:'invalid-metadata'});
});

test('exact current account/message/authority/visibility scope enforced, no stale private response on revoke',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  for(const other of [{...scope,workspaceId:'w2'},{...scope,hostId:'h2'},{...scope,installationId:'i2'},{...scope,actorId:'a2'},
    {...scope,provider:'p2'},{...scope,accountId:'ac2'},{...scope,messageId:'m2'},{...scope,accountRevision:2},{...scope,authorityRevision:2},{...scope,visibilityRevision:2},{...scope,messageRevision:2}]){
    const h=harness(privateRecord());
    assert.deepEqual(renderPlainMailView(other,h.source),{status:'denied'});
    assert.equal(h.calls,1);
  }
  const invalid=harness();
  assert.deepEqual(renderPlainMailView({...scope,authorityRevision:0},invalid.source),{status:'denied'});
  assert.deepEqual(renderPlainMailView({...scope,owner:true},invalid.source),{status:'denied'});
  assert.equal(invalid.calls,0);
  for(const status of ['denied','unavailable'] as const){
    const h=harness(privateRecord());h.reply={status};
    assert.deepEqual(renderPlainMailView(scope,h.source),{status});
  }
});

test('current byte/envelope/proof changes with reused revision and late revoked source discard view',async()=>{
  const {renderPlainMailView}=await import('../index.ts');
  const changes=[privateRecord(part(byteText('changed body'))),record(),
    {...privateRecord(),envelope:{...privateEnvelope,subject:'changed subject'}},
    {...privateRecord(),attachments:[{...attachments[0],name:'changed.png'}]}] as AuthorizedPartRecord[];
  for(const changed of changes){
    const h=harness(privateRecord());
    h.onResolve(calls=>({status:'current',record:calls===1?privateRecord():changed}));
    assert.deepEqual(renderPlainMailView(scope,h.source),{status:'stale-view'});
    assert.equal(h.calls,2);
  }
  const mutable=byteText('first'),sameRecord=record(part(mutable)),mutated=harness(sameRecord);
  mutated.onResolve(calls=>{if(calls===2)mutable[0]=120;return {status:'current',record:sameRecord};});
  assert.deepEqual(renderPlainMailView(scope,mutated.source),{status:'stale-view'});
  const final=harness(privateRecord());final.onResolve(calls=>calls===3?{status:'denied'}:{status:'current',record:privateRecord()});
  assert.deepEqual(renderPlainMailView(scope,final.source),{status:'stale-view'});
  assert.equal(final.calls,3);
  const unverified=harness();unverified.reply={status:'current',record:record(),token:'never inspect'} as unknown as BrokerReply;
  assert.deepEqual(renderPlainMailView(scope,unverified.source),{status:'invalid-metadata'});
});
