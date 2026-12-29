import assert from "node:assert/strict";
import {startPreview} from "./preview.mjs";
const pw=await import(process.env.PLAYWRIGHT_MODULE??"playwright"),preview=await startPreview();
let browser;
try{
  browser=await pw.chromium.launch({executablePath:process.env.CHROMIUM_PATH??undefined,headless:true,chromiumSandbox:true,args:["--disable-dev-shm-usage","--disable-gpu","--renderer-process-limit=2"]});
  const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce"});
  const page=await context.newPage(),errors=[],external=[];
  page.setDefaultTimeout(3500);page.on("pageerror",error=>errors.push(error.message));
  await context.route("**/*",route=>{
    if(route.request().url().startsWith(preview.url))return route.continue();
    external.push("Non-preview request");return route.abort();
  });
  await page.goto(preview.url);
  const card=page.getByRole("form",{name:"Question"});
  const received=page.locator("#received"),send=card.getByRole("button",{name:"Submit answer"});
  const radio=name=>card.getByRole("radio",{name,exact:true});
  const firstName="Review the layout <literal> Recommended",secondName="Check the budget",thirdName="Inspect the schedule";
  const a=radio(firstName),b=radio(secondName),c=radio(thirdName);
  await a.waitFor();assert.equal(await a.isChecked(),false);assert.equal(await b.isChecked(),false);assert.ok(await send.isDisabled());
  await a.focus();await page.keyboard.press("2");
  const baseObservation={first:await a.isChecked(),second:await b.isChecked(),third:await c.isChecked(),focused:await a.evaluate(node=>document.activeElement===node),received:await received.textContent(),number:await b.getAttribute("aria-keyshortcuts")};
  process.stdout.write("Native digit selection: "+JSON.stringify(baseObservation)+"\n");
  assert.equal(baseObservation.second,true,"Native key 2 did not select the second current radio option");
  assert.equal(baseObservation.first,false);assert.equal(baseObservation.third,false);assert.equal(baseObservation.focused,true);assert.equal(baseObservation.received,"Answers received: 0");
  assert.equal(baseObservation.number,"2");assert.equal(await a.getAttribute("aria-keyshortcuts"),"1");assert.equal(await c.getAttribute("aria-keyshortcuts"),"3");
  assert.deepEqual(await card.locator("kbd[data-numbered-choice]").allTextContents(),["1","2","3"]);
  for(const marker of await card.locator("kbd[data-numbered-choice]").all())assert.ok(await marker.isVisible());
  assert.ok(await card.getByText("Press 1–3 to select an option when focus is in this question and outside text entry.",{exact:true}).isVisible());
  assert.ok(await send.isEnabled());
  await page.keyboard.press("3");assert.equal(await c.isChecked(),true);assert.equal(await b.isChecked(),false);
  const notes=card.getByRole("textbox",{name:"Optional notes"});
  await notes.focus();await page.keyboard.type("12");assert.equal(await notes.inputValue(),"12");assert.equal(await c.isChecked(),true);
  await notes.evaluate(node=>node.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true})));
  assert.ok(await send.isDisabled());assert.equal(await a.getAttribute("aria-keyshortcuts"),null);
  await a.focus();await page.keyboard.press("2");assert.equal(await c.isChecked(),true);assert.equal(await b.isChecked(),false);
  await notes.evaluate(node=>node.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true})));
  assert.equal(await notes.inputValue(),"12");assert.equal(await a.getAttribute("aria-keyshortcuts"),"1");
  await a.focus();await page.keyboard.press("Shift+2");assert.equal(await c.isChecked(),true);
  await page.getByRole("button",{name:"Single choice"}).focus();await page.keyboard.press("1");assert.equal(await c.isChecked(),true);
  await page.getByRole("button",{name:"Multiple choice"}).click();
  const box=name=>card.getByRole("checkbox",{name,exact:true});
  const aa=box(firstName),bb=box(secondName),cc=box(thirdName);
  assert.equal(await aa.isChecked(),false);assert.equal(await bb.isChecked(),false);assert.equal(await cc.isChecked(),false);
  await page.evaluate(()=>{window.numberedRepeatEvidence=[];document.addEventListener("keydown",event=>{
    if(event.key==="2")window.numberedRepeatEvidence.push({trusted:event.isTrusted,repeat:event.repeat});
  },true);});
  await aa.focus();await page.keyboard.down("2");assert.equal(await bb.isChecked(),true);
  await page.keyboard.down("2");assert.equal(await bb.isChecked(),true);await page.keyboard.up("2");
  assert.deepEqual(await page.evaluate(()=>window.numberedRepeatEvidence),[{trusted:true,repeat:false},{trusted:true,repeat:true}]);
  await page.keyboard.press("3");assert.equal(await bb.isChecked(),true);assert.equal(await cc.isChecked(),true);
  await page.keyboard.press("1");assert.ok(await card.getByText("Select at most 2 options.",{exact:true}).isVisible());assert.ok(await send.isDisabled());
  await page.keyboard.press("2");assert.equal(await bb.isChecked(),false);assert.equal(await aa.isChecked(),true);assert.equal(await cc.isChecked(),true);assert.ok(await send.isEnabled());
  await page.getByRole("button",{name:"Disable answer"}).click();
  assert.ok(await aa.isDisabled());assert.ok(await bb.isDisabled());assert.ok(await send.isDisabled());
  assert.equal(await aa.getAttribute("aria-keyshortcuts"),null);assert.ok(!(await card.locator(".question-shortcut-hint").isVisible()));
  await page.keyboard.press("3");assert.equal(await cc.isChecked(),false);
  await page.getByRole("button",{name:"Enable answer"}).click();assert.equal(await aa.getAttribute("aria-keyshortcuts"),"1");
  await page.getByRole("button",{name:"Free text"}).click();
  const field=card.getByRole("textbox",{name:"Answer",exact:true});await field.focus();await page.keyboard.type("123");
  assert.equal(await field.inputValue(),"123");assert.equal(await card.locator("kbd[data-numbered-choice]").count(),0);
  assert.ok(!(await card.locator(".question-shortcut-hint").isVisible()));
  await page.getByRole("button",{name:"Disconnect"}).click();assert.ok(!(await field.isVisible()));
  await page.getByRole("button",{name:"Reconnect"}).click();assert.equal(await field.inputValue(),"");
  assert.equal(await received.textContent(),"Answers received: 0");
  await page.evaluate(async()=>{
    const {createQuestionCard}=await import("/model.ts");const {mountQuestions}=await import("/view.ts");
    const options=Array.from({length:12},(_,index)=>({id:"option-"+(index+1),label:"Synthetic option "+(index+1),recommended:false}));
    let question={scope:{viewer:"v",workspace:"w",thread:"t",question:"q",version:"v1",revision:"r1"},prompt:"Synthetic numbered options",notesAllowed:false,spec:{kind:"single",options},status:"open",available:true,reason:"",resolvedBy:null};
    let submits=0;
    const model=createQuestionCard({current:()=>question,async answer(request){submits++;return {scope:request.scope,outcome:"refused"};}});
    model.refresh();const container=document.createElement("section");container.id="numbered-current-fixture";
    const main=document.querySelector("main");if(!main)throw Error("Missing fixture root");main.append(container);mountQuestions(container,model);
    window.numberedCurrentFixture={
      replaceCurrent(){question={...question,scope:{...question.scope,version:"v2",revision:"r2"}};},
      resolveCurrent(){question={...question,status:"resolved",available:false,reason:"",resolvedBy:"Synthetic reviewer"};model.refresh();},
      inspect(){const view=model.view();return {version:view.question?.scope.version,choices:view.draft.choices,state:view.state,submits};},
    };
  });
  const extra=page.locator("#numbered-current-fixture"),option=n=>extra.getByRole("radio",{name:"Synthetic option "+n,exact:true});
  assert.equal(await option(9).getAttribute("aria-keyshortcuts"),"9");assert.equal(await option(10).getAttribute("aria-keyshortcuts"),null);
  assert.equal(await option(12).getAttribute("aria-keyshortcuts"),null);assert.equal(await extra.locator("kbd[data-numbered-choice]").count(),9);
  await option(1).focus();await page.keyboard.press("9");assert.equal(await option(9).isChecked(),true);
  await page.keyboard.press("0");assert.equal(await option(9).isChecked(),true);assert.equal(await option(10).isChecked(),false);
  await page.evaluate(()=>window.numberedCurrentFixture.replaceCurrent());
  await page.keyboard.press("2");
  assert.deepEqual(await page.evaluate(()=>window.numberedCurrentFixture.inspect()),{version:"v2",choices:[],state:"open",submits:0});
  await option(1).focus();await page.keyboard.press("2");assert.equal(await option(2).isChecked(),true);
  assert.deepEqual(await page.evaluate(()=>window.numberedCurrentFixture.inspect()),{version:"v2",choices:["option-2"],state:"open",submits:0});
  await page.evaluate(()=>window.numberedCurrentFixture.resolveCurrent());
  assert.ok(await extra.getByText("Resolved by Synthetic reviewer",{exact:true}).isVisible());
  assert.ok(!(await extra.locator(".question-shortcut-hint").isVisible()));
  assert.deepEqual(await page.evaluate(()=>window.numberedCurrentFixture.inspect()),{version:"v2",choices:[],state:"resolved",submits:0});
  assert.equal(await received.textContent(),"Answers received: 0");assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  process.stdout.write("Actual Chromium: bounded native numbered selection, repeat, text entry, composition guard, current scope and no submit passed.\n");
}finally{try{await browser?.close();}finally{await preview.close();}}
