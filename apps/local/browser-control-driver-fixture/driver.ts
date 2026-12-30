import type {ControlDriver,ControlInput,InputAcknowledgement,Ticket} from '../computer-control/control.ts';

type MouseButton='left'|'right'|'middle';
type Point=Readonly<{x:number;y:number;button:number}>;
type Witness=Readonly<{
  pointerUps:number;pointer:Point|null;dragMoves:number;wheels:number;lastWheel:{dx:number;dy:number}|null;scrollEnds:number;scrollX:number;scrollY:number;
  keyDowns:number;key:string;modifiers:readonly string[];inputs:number;data:string|null;
}>;
type PagePort={
  url():string;
  isClosed():boolean;
  viewportSize():{width:number;height:number}|null;
  mouse:{
    move(x:number,y:number,options?:{steps:number}):Promise<void>;
    down(options:{button:MouseButton}):Promise<void>;
    up(options:{button:MouseButton}):Promise<void>;
    wheel(dx:number,dy:number):Promise<void>;
  };
  keyboard:{down(key:string):Promise<void>;up(key:string):Promise<void>;insertText(text:string):Promise<void>};
  evaluate<T>(fn:()=>T):Promise<T>;
  waitForFunction<T>(fn:(arg:T)=>boolean,arg:T,options:{timeout:number}):Promise<{dispose():Promise<void>}>;
  screenshot(options:{type:'png';animations:'disabled';caret:'hide';scale:'css';timeout:number}):Promise<Uint8Array>;
};
type Hooks=Readonly<{beforeInputAck?:(ticket:Ticket)=>Promise<void>|void;beforeFrameReturn?:(ticket:Ticket)=>Promise<void>|void}>;
export const viewport=Object.freeze({width:720,height:560});
const keys=new Set(['KeyA','KeyB','Enter','Tab','Backspace','ArrowLeft','ArrowRight']);
const buttons={primary:{playwright:'left',number:0},secondary:{playwright:'right',number:2},middle:{playwright:'middle',number:1}} as const;
const unavailable=()=>new Error('Fixture browser unavailable');
const isCount=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;

export function createOwnedBrowserDriver(page:PagePort,expectedUrl:string,volume:string,hooks:Hooks={}){
  const fixed=new URL(expectedUrl);
  if(fixed.protocol!=='http:'||fixed.hostname!=='127.0.0.1'||!fixed.port||
    !/^\/[ab]\/(start|read)$/u.test(fixed.pathname)||fixed.search||fixed.hash||fixed.username||fixed.password||
    typeof volume!=='string'||!volume||volume.length>128)throw unavailable();
  const active=new Set<Promise<unknown>>(),pressed=new Set<string>();
  let held:MouseButton|null=null,drains=0;
  const steps:string[]=[],waiters:{count:number;resolve:()=>void}[]=[];
  function verifyPage(ticket?:Ticket){
    const size=page.viewportSize();
    if(page.isClosed()||page.url()!==expectedUrl||size?.width!==viewport.width||size.height!==viewport.height||
      ticket&&(ticket.volume!==volume||typeof ticket.generation!=='bigint'||ticket.generation<0n))throw unavailable();
  }
  function coordinate(x:number,y:number){
    if(!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=viewport.width||y>=viewport.height)throw unavailable();
  }
  function track<T>(work:()=>Promise<T>):Promise<T>{
    const pending=work();active.add(pending);
    void pending.then(()=>active.delete(pending),()=>active.delete(pending));
    return pending;
  }
  async function idle(){
    while(active.size)await Promise.allSettled([...active]);
    if(held!==null||pressed.size!==0)throw unavailable();
  }
  async function sample():Promise<Witness>{
    const value=await page.evaluate(()=>{
      const source=document.getElementById('fixture-evidence')?.textContent;
      if(!source)throw Error('Fixture evidence unavailable');
      return JSON.parse(source) as Witness;
    });
    if(!value||![value.pointerUps,value.dragMoves,value.wheels,value.scrollEnds,value.keyDowns,value.inputs,value.scrollX,value.scrollY].every(isCount))throw unavailable();
    return value;
  }
  async function witnessed(event:ControlInput,before:Witness,buttonNumber:number|null){
    const handle=await page.waitForFunction(({event,before,buttonNumber})=>{
      const raw=document.getElementById('fixture-evidence')?.textContent;
      if(!raw)return false;
      const now=JSON.parse(raw) as Witness;
      switch(event.kind){
        case 'click':return now.pointerUps===before.pointerUps+1&&now.pointer?.x===event.x&&now.pointer.y===event.y&&now.pointer.button===buttonNumber;
        case 'drag':return now.pointerUps===before.pointerUps+1&&now.dragMoves>before.dragMoves&&now.pointer?.x===event.toX&&now.pointer.y===event.toY&&now.pointer.button===buttonNumber;
        case 'scroll':return now.wheels===before.wheels+1&&now.lastWheel?.dx===event.dx&&now.lastWheel.dy===event.dy&&
          now.scrollEnds>before.scrollEnds&&((event.dx!==0&&now.scrollX!==before.scrollX)||(event.dy!==0&&now.scrollY!==before.scrollY));
        case 'key':return now.keyDowns>before.keyDowns&&now.key===event.code&&now.modifiers.length===event.modifiers.length&&event.modifiers.every(m=>now.modifiers.includes(m));
        case 'text':return now.inputs>before.inputs&&now.data===event.text;
      }
    },{event,before,buttonNumber},{timeout:2500});
    await handle.dispose();
  }
  async function pointer(event:Extract<ControlInput,{kind:'click'|'drag'}>){
    coordinate(event.x,event.y);
    if(event.kind==='drag')coordinate(event.toX,event.toY);
    const button=buttons[event.button].playwright;
    await page.mouse.move(event.x,event.y);
    held=button;
    try{
      await page.mouse.down({button});
      if(event.kind==='drag')await page.mouse.move(event.toX,event.toY,{steps:4});
    }finally{
      await page.mouse.up({button});held=null;
    }
  }
  async function keyboard(event:Extract<ControlInput,{kind:'key'}>){
    if(!keys.has(event.code)||event.modifiers.some(m=>m!=='Shift'))throw unavailable();
    const owned=[...event.modifiers,event.code];
    try{
      for(const code of owned){pressed.add(code);await page.keyboard.down(code);}
    }finally{
      let failed=false;
      for(const code of owned.slice().reverse()){
        if(pressed.has(code))try{await page.keyboard.up(code);pressed.delete(code);}catch{failed=true;}
      }
      if(failed)throw unavailable();
    }
  }
  const driver:ControlDriver=Object.freeze({
    stopAgent(){steps.push('stop');return 'stopped' as const;},
    suspendObservation(){steps.push('suspend');return 'suspended' as const;},
    async drainInput(){
      await idle();steps.push('drain');drains++;
      for(let i=waiters.length-1;i>=0;i--)if(drains>waiters[i].count){const w=waiters.splice(i,1)[0];w.resolve();}
      return 'drained' as const;
    },
    sendInput(event:ControlInput,ticket:Ticket):Promise<InputAcknowledgement>{
      return track(async()=>{
        verifyPage(ticket);const before=await sample();
        steps.push('input:'+event.kind);
        let buttonNumber:number|null=null;
        if(event.kind==='click'||event.kind==='drag'){
          buttonNumber=buttons[event.button].number;await pointer(event);
        }else if(event.kind==='scroll'){
          coordinate(event.x,event.y);await page.mouse.move(event.x,event.y);await page.mouse.wheel(event.dx,event.dy);
        }else if(event.kind==='key')await keyboard(event);
        else if(event.kind==='text')await page.keyboard.insertText(event.text);
        else throw unavailable();
        await witnessed(event,before,buttonNumber);verifyPage(ticket);
        await hooks.beforeInputAck?.(ticket);verifyPage(ticket);
        return Object.freeze({state:'settled',ticket});
      });
    },
    readFrame(ticket:Ticket):Promise<Uint8Array>{
      return track(async()=>{
        verifyPage(ticket);steps.push('capture');
        const png=await page.screenshot({type:'png',animations:'disabled',caret:'hide',scale:'css',timeout:2500});
        verifyPage(ticket);
        await hooks.beforeFrameReturn?.(ticket);verifyPage(ticket);
        return png;
      });
    },
  });
  return Object.freeze({
    driver,
    waitIdle:idle,
    get drainCount(){return drains;},
    steps:()=>steps.slice(),
    waitForDrainAfter(count:number){
      if(drains>count)return Promise.resolve();
      return new Promise<void>(resolve=>waiters.push({count,resolve}));
    },
  });
}
