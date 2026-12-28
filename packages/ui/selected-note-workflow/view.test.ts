import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {parseNoteView} from './view.ts';
const text='Literal <note> नमस्ते\r\nsecond line',bytes=Buffer.from(text,'utf8'),digest=createHash('sha256').update(bytes).digest('hex');
const review={status:'review',viewKey:'00000000-0000-4000-8000-000000000001',text,length:bytes.length,digest,contentType:'text/plain'};
test('renderer copies complete literal selection and rejects foreign review or malformed metadata',()=>{
 const v=parseNoteView(review);assert.equal(v.status,'review');if(v.status!=='review')return assert.fail();assert.equal(v.text,text);assert.equal(v.length,bytes.length);assert.ok(Object.isFrozen(v));
 for(const raw of [{...review,artifactId:'foreign'},{...review,reviewId:'foreign'},{...review,requestKey:'foreign'},{...review,path:'foreign'},{...review,length:1},{...review,digest:'not-hex'},{...review,contentType:'text/html'},{...review,text:'\0'},{...review,text:'\uD800',length:3},{...review,viewKey:'x'},{status:'unknown',text}])assert.throws(()=>parseNoteView(raw));
 const ready={status:'ready',length:bytes.length,digest,contentType:'text/plain'};assert.deepEqual(parseNoteView(ready),ready);assert.throws(()=>parseNoteView({...ready,id:'foreign'}));
 let called=0;const getter={...review};Object.defineProperty(getter,'text',{enumerable:true,get(){called++;return text;}});assert.throws(()=>parseNoteView(getter));assert.equal(called,0);
});
