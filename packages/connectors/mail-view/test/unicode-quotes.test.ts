import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderPlainMailView,MAIL_VIEW_LIMITS,type ParsedPart} from '../index.ts';
import {byteText,encoded,harness,part,record,scope} from './fixture.ts';
function view(input:ParsedPart){
  const fixture=harness(record(input)),result=renderPlainMailView(scope,fixture.source);
  assert.equal(result.status,'view');if(result.status!=='view')return assert.fail();
  assert.equal(fixture.calls,3);assert.equal(result.renderAs,'textContent');assert.equal(result.body.renderAs,'textContent');return result.body;
}
test('8bit mixed hard Unicode and CRLF boundaries retain exact UTF-16 quote ranges and literal text',()=>{
  const raw='Ordinary 🌱\u2028> first\u2029> second\r\nnormal\u2028> third\u2029ordinary';
  const body=view(part(byteText(raw),'8bit')),expected=raw.replace(/\r\n/g,'\n');
  assert.equal(body.text,expected);assert.equal(body.quoteRangesLimited,false);
  assert.deepEqual(body.quoteRanges,[{start:expected.indexOf('> first'),end:expected.indexOf('normal')},{start:expected.indexOf('> third'),end:expected.indexOf('ordinary')}]);
  assert.deepEqual(body.quoteRanges.map(range=>body.text.slice(range.start,range.end)),['> first\u2029> second\n','> third\u2029']);
});
const separated='> first\u2028ordinary\u2029> second';
for(const [name,input] of [
  ['base64',part(encoded(separated),'base64')],
  ['quoted-printable',part(byteText('> first=E2=80=A8ordinary=E2=80=A9> second'),'quoted-printable')],
] as const)test(name+' hard separators do not incorrectly include ordinary prose in quoted ranges',()=>{
  const body=view(input);assert.equal(body.text,separated);assert.equal(body.quoteRangesLimited,false);
  assert.deepEqual(body.quoteRanges,[{start:0,end:separated.indexOf('ordinary')},{start:separated.indexOf('> second'),end:separated.length}]);
  assert.deepEqual(body.quoteRanges.map(range=>body.text.slice(range.start,range.end)),['> first\u2028','> second']);
});
test('Unicode-separated disjoint quote cap groups the last adjacent lines and retains every unstyled code unit',()=>{
  const repeated='> quote\u2028ordinary\u2029',last='> final first\u2028> final second\u2029',tail='ordinary\u2029> omitted\u2028ordinary';
  const raw=repeated.repeat(MAIL_VIEW_LIMITS.quoteRanges-1)+last+tail,body=view(part(encoded(raw),'base64'));
  assert.equal(body.text,raw);assert.equal(body.quoteRanges.length,MAIL_VIEW_LIMITS.quoteRanges);assert.equal(body.quoteRangesLimited,true);
  assert.ok(body.quoteRanges.slice(0,-1).every(range=>body.text.slice(range.start,range.end)==='> quote\u2028'));
  const final=body.quoteRanges.at(-1);assert.ok(final);assert.deepEqual(final,{start:raw.indexOf('> final first'),end:raw.indexOf(tail)});assert.equal(body.text.slice(final.start,final.end),last);
  assert.ok(body.quoteRanges.every((range,index)=>range.start<range.end&&(index===0||body.quoteRanges[index-1].end<range.start)));assert.ok(body.text.endsWith(tail));
});
test('LF-only exact quote grouping and unquoted visible greater-than remain unchanged',()=>{
  const raw='ordinary > character\r\n> one\r\n> two\r\nremaining > character';const body=view(part(byteText(raw)));
  assert.equal(body.text,raw.replace(/\r\n/g,'\n'));assert.deepEqual(body.quoteRanges.map(range=>body.text.slice(range.start,range.end)),['> one\n> two\n']);assert.equal(body.quoteRangesLimited,false);
});
