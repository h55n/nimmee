import {test} from "node:test";
import assert from "node:assert/strict";
import {bindComposer, type Selection} from "./selection.ts";

function fixture() {
  const selected:Selection = Object.freeze({
    context:{scope:{viewer:"me",workspace:"test",thread:"room",revision:"r1"},available:true,reason:""},
    rosterRevision:"r1",
    members:[{id:"one",name:"Sam",detail:"Research",mentionable:true},{id:"two",name:"Sam",detail:"Support",mentionable:true}],
    commands:[{id:"cmd",name:"review",label:"Review",description:"Review text",available:true,reason:"",args:[]}]
  });
  let current:Selection|null=selected;
  const calls:unknown[]=[];
  const editor=bindComposer({
    current:()=>current,
    async append(expected,text,recipients,signal){
      if(expected!==current||signal.aborted)return "refused";
      calls.push([text,recipients.mentions,recipients.rosterRevision]);
      return "accepted";
    }
  });
  return {editor,calls,replace(){current={...selected};},revoke(){current=null;}};
}
const draft=(text:string,start=text.length)=>({text,selection:{start,end:start}});

test("mention selection retires slash options and requires explicit send",async()=>{
  const {editor,calls}=fixture();
  assert.ok(editor.edit(draft("/rev")));
  const first=editor.view()!.slash;
  assert.ok(first.selectedKey);
  assert.equal(await editor.submit(),false);
  assert.ok(editor.menu(true));
  assert.equal(editor.complete(first.generation,first.selectedKey),false);
  assert.equal(await editor.submit(),false);
  assert.ok(editor.choose(editor.view()!.mentions.version,1));
  assert.equal(editor.complete(first.generation,first.selectedKey),false);
  const active=editor.view()!.slash;
  assert.ok(editor.complete(active.generation,active.selectedKey!));
  assert.equal(editor.view()!.composer.draft.text.trim(),"/review");
  assert.deepEqual(calls,[]);
  editor.dismiss();
  const text=editor.view()!.composer.draft.text;
  assert.equal(await editor.submit(),true);
  assert.deepEqual(calls,[[text,["two"],"r1"]]);
  assert.equal(editor.view()!.mentions.selected.length,0);
  assert.equal(await editor.submit(),false);
});

test("UTF-16 edits preserve surrounding text and reject a stale proposal",()=>{
  const {editor}=fixture();
  const text="😊\n/rev";
  editor.edit(draft(text));
  const old=editor.view()!.slash;
  assert.ok(old.selectedKey);
  editor.edit(draft(text+"i"));
  assert.equal(editor.complete(old.generation,old.selectedKey),false);
  const next=editor.view()!.slash;
  assert.ok(editor.complete(next.generation,next.selectedKey!));
  const result=editor.view()!.composer.draft;
  assert.equal(result.text.trim(),"😊\n/review");
  assert.equal(result.selection.start,result.text.length);
});

test("composition, replacement and loss of authority never append a stale draft",async()=>{
  for(const action of ["replace","revoke"] as const){
    const f=fixture(),e=f.editor;
    e.edit(draft("Hello"));
    e.composition(true);
    assert.equal(e.menu(true),false);
    assert.equal(await e.submit(),false);
    e.composition(false);
    e.menu(true);
    const version=e.view()!.mentions.version;
    f[action]();
    assert.equal(e.choose(version,0),false);
    assert.equal(e.view(),null);
    assert.equal(await e.submit(),false);
    assert.deepEqual(f.calls,[]);
  }
});

test("invalid UTF-16 or a split caret blocks sending even the previous draft",async()=>{
  for(const invalid of [draft("\ud800"),draft("😊",1),{text:"😊",selection:{start:0,end:1}}]){
    const {editor,calls}=fixture();
    assert.ok(editor.edit(draft("Earlier text")));
    assert.equal(editor.edit(invalid),false);
    assert.equal(await editor.submit(),false);
    assert.deepEqual(calls,[]);
    assert.ok(editor.edit(draft("Corrected 😊")));
    assert.equal(await editor.submit(),true);
  }
});

test("a second draft cannot inherit recipients while the first send finishes",async()=>{
  const {editor,calls}=fixture();
  editor.edit(draft("First"));
  editor.menu(true);
  editor.choose(editor.view()!.mentions.version,0);
  const sending=editor.submit();
  for(let turn=0;turn<12 && editor.view()!.composer.state==="pending";turn++) await Promise.resolve();
  assert.equal(editor.view()!.composer.state,"idle");
  assert.equal(editor.view()!.submitting,true);
  assert.equal(editor.edit(draft("Second")),false);
  assert.equal(await sending,true);
  assert.equal(editor.edit(draft("Second")),true);
  assert.equal(await editor.submit(),true);
  assert.deepEqual(calls,[["First",["one"],"r1"],["Second",[],"r1"]]);
});

test("observed scope retirement aborts a pending append without another render",async()=>{
  const selection:Selection={context:{scope:{viewer:"me",workspace:"test",thread:"room",revision:"r1"},available:true,reason:""},
    rosterRevision:"one",members:[],commands:[]};
  let active=true;
  let signal:AbortSignal|undefined;
  const editor=bindComposer({
    current:()=>active?selection:null,
    append(_selection,_text,_projection,abort){
      signal=abort;
      return new Promise(resolve=>abort.addEventListener("abort",()=>resolve("refused"),{once:true}));
    }
  });
  editor.edit(draft("Draft"));
  const pending=editor.submit();
  active=false;
  assert.equal(editor.edit(draft("Another draft")),false);
  assert.equal(signal?.aborted,true);
  assert.equal(await pending,false);
});
