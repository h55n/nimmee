import type {Readable,Writable} from "node:stream";
import {isAbsolute} from "node:path";
import {types} from "node:util";

export const MAX_FRAME_BYTES=262_144;
const MAX_WIRE_BYTES=4*1024*1024, MAX_WIRE_MESSAGES=4096, MAX_PROMPT_BYTES=65_536, MAX_TEXT_BYTES=1_048_576;
type Code="invalid_input"|"invalid_state"|"unsupported_protocol"|"auth_required"|"protocol_error"|"provider_error"|"connection_closed"|"timeout"|"limit"|"consumer_error";
export class AcpError extends Error {
  readonly code:Code;
  readonly uncertain:boolean;
  constructor(code:Code,uncertain=false){super("ACP "+code);this.name="AcpError";this.code=code;this.uncertain=uncertain;}
}
type StopReason="end_turn"|"max_tokens"|"max_turn_requests"|"refusal"|"cancelled";
export type TurnResult=Readonly<{stopReason:StopReason;cancelRequested:boolean;visibleBytes:number;deniedRequests:number}>;
type Phase="fresh"|"initializing"|"initialized"|"opening"|"ready"|"prompting"|"finished"|"closed";
type Method="initialize"|"session/new"|"session/prompt";
type Pending={id:number;method:Method;resolve:(x:unknown)=>void;reject:(e:AcpError)=>void;deadline:number;timer:ReturnType<typeof setTimeout>};
type Options=Readonly<{cwd:string;requestTimeoutMs:number;cancelTimeoutMs:number}>;
const plain=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const token=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=256&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v);
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v);
const rpcId=(v:unknown):v is string|number=>token(v)||integer(v);
const stop=(v:unknown):v is StopReason=>v==="end_turn"||v==="max_tokens"||v==="max_turn_requests"||v==="refusal"||v==="cancelled";
const bytes=(v:string)=>Buffer.byteLength(v,"utf8");

function snapshotOptions(input:unknown):Options{
  try{
    if(input===null||typeof input!=="object"||types.isProxy(input)||Array.isArray(input))
      throw new AcpError("invalid_input");
    const prototype=Object.getPrototypeOf(input);
    if((prototype!==Object.prototype&&prototype!==null)||Reflect.ownKeys(input).length!==3)
      throw new AcpError("invalid_input");
    const data=(key:string):unknown=>{
      const field=Object.getOwnPropertyDescriptor(input,key);
      if(!field||field.enumerable!==true||!Object.hasOwn(field,"value"))
        throw new AcpError("invalid_input");
      return field.value;
    };
    const cwd=data("cwd"),requestTimeoutMs=data("requestTimeoutMs"),cancelTimeoutMs=data("cancelTimeoutMs");
    if(typeof cwd!=="string"||cwd.length===0||cwd.length>4096||/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(cwd)||!isAbsolute(cwd)||
      !integer(requestTimeoutMs)||requestTimeoutMs<1||requestTimeoutMs>120_000||
      !integer(cancelTimeoutMs)||cancelTimeoutMs<1||cancelTimeoutMs>5_000)
      throw new AcpError("invalid_input");
    return Object.freeze({cwd,requestTimeoutMs,cancelTimeoutMs});
  }catch{throw new AcpError("invalid_input");}
}

export class AcpTextClient {
  readonly #fromAgent:Readable;
  readonly #toAgent:Writable;
  readonly #options:Options;
  readonly #frame=Buffer.alloc(MAX_FRAME_BYTES);
  #used=0;#inBytes=0;#outBytes=0;#inMessages=0;#outMessages=0;#queuedBytes=0;
  #phase:Phase="fresh";#failure:AcpError|null=null;#nextId=1;#pending:Pending|null=null;#session:string|null=null;
  #visibleBytes=0;#denied=0;#cancelRequested=false;#onDelta:((text:string)=>void)|null=null;

  // The authenticated host already owns and isolates these binary streams. ACP uses the child process's stdio. https://agentclientprotocol.com/protocol/v1/transports
  // This adapter cannot launch, authorize, resume, or terminate a provider process; it only closes its connection. https://nodejs.org/api/child_process.html#subprocesskillsignal
  constructor(fromAgent:Readable,toAgent:Writable,options:Options){
    const checked=snapshotOptions(options);
    this.#fromAgent=fromAgent;this.#toAgent=toAgent;this.#options=checked;
    fromAgent.on("data",this.#data);
    fromAgent.on("end",this.#end);fromAgent.on("close",this.#end);
    fromAgent.on("error",this.#end);toAgent.on("error",this.#end);toAgent.on("close",this.#end);
  }
  #isClosed(){return this.#phase==="closed";}
  #end=()=>{if(this.#phase!=="finished")this.#fault("connection_closed");};
  #requireOpen(){if(this.#isClosed())throw this.#failure??new AcpError("connection_closed");}
  #fault(code:Code){
    if(this.#phase==="closed")return;
    const active=this.#pending;
    const uncertain=active?.method==="session/prompt"||this.#phase==="prompting"||(this.#phase==="finished"&&this.#onDelta!==null);
    this.#phase="closed";this.#pending=null;this.#onDelta=null;this.#failure=new AcpError(code,uncertain);this.#frame.fill(0);
    if(active){clearTimeout(active.timer);active.reject(this.#failure);}
    this.#fromAgent.off("data",this.#data);
    this.#fromAgent.destroy();this.#toAgent.destroy();
  }
  #data=(chunk:unknown)=>{
    if(this.#phase==="closed")return;
    if(!Buffer.isBuffer(chunk)){this.#fault("protocol_error");return;}
    this.#inBytes+=chunk.length;
    if(this.#inBytes>MAX_WIRE_BYTES){this.#fault("limit");return;}
    let start=0;
    while(start<chunk.length){
      const lf=chunk.indexOf(10,start),end=lf<0?chunk.length:lf,length=end-start;
      if(this.#used+length>MAX_FRAME_BYTES){this.#fault("limit");return;}
      chunk.copy(this.#frame,this.#used,start,end);this.#used+=length;
      if(lf<0)return;
      if(++this.#inMessages>MAX_WIRE_MESSAGES||this.#used===0){this.#fault(this.#used===0?"protocol_error":"limit");return;}
      let value:unknown;
      try{value=JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(this.#frame.subarray(0,this.#used)));}
      catch{this.#fault("protocol_error");return;}
      this.#frame.fill(0,0,this.#used);this.#used=0;start=end+1;
      this.#message(value);
      if(this.#isClosed())return;
    }
  };
  #send(value:Record<string,unknown>){
    if(this.#phase==="closed")return false;
    const output=Buffer.from(JSON.stringify(value)+"\n","utf8");
    if(output.length-1>MAX_FRAME_BYTES||this.#queuedBytes+output.length>MAX_FRAME_BYTES*2||
        this.#outBytes+output.length>MAX_WIRE_BYTES||this.#outMessages+1>MAX_WIRE_MESSAGES){this.#fault("limit");return false;}
    this.#outMessages++;this.#outBytes+=output.length;this.#queuedBytes+=output.length;
    try{
      this.#toAgent.write(output,(error?:Error|null)=>{
        this.#queuedBytes-=output.length;
        if(error)this.#fault("connection_closed");
      });
      return true;
    }catch{this.#fault("connection_closed");return false;}
  }
  #request(method:Method,params:Record<string,unknown>):Promise<unknown>{
    if(this.#pending||this.#phase==="closed")return Promise.reject(new AcpError("invalid_state"));
    return new Promise((resolve,reject)=>{
      const id=this.#nextId++;
      const timer=setTimeout(()=>this.#fault("timeout"),this.#options.requestTimeoutMs);
      this.#pending={id,method,resolve,reject,timer,deadline:performance.now()+this.#options.requestTimeoutMs};
      this.#send({jsonrpc:"2.0",id,method,params});
    });
  }
  #protocol():never{
    const uncertain=this.#phase==="prompting"||this.#phase==="finished";
    this.#fault("protocol_error");throw new AcpError("protocol_error",uncertain);
  }
  #expirePending(now:number):boolean{
    if(!this.#pending||now<this.#pending.deadline)return false;
    this.#fault("timeout");return true;
  }
  #message(value:unknown){
    if(this.#expirePending(performance.now()))return;
    if(!plain(value)||value.jsonrpc!=="2.0"){this.#fault("protocol_error");return;}
    if(Object.hasOwn(value,"method")){
      if(!token(value.method)||Object.hasOwn(value,"result")||Object.hasOwn(value,"error")){this.#fault("protocol_error");return;}
      if(Object.hasOwn(value,"id")){
        if(!rpcId(value.id)){this.#fault("protocol_error");return;}
        this.#denied++;
        if(value.method==="session/request_permission"&&this.#phase==="prompting"&&plain(value.params)&&value.params.sessionId===this.#session){
          if(this.#send({jsonrpc:"2.0",id:value.id,result:{outcome:{outcome:"cancelled"}}}))this.cancel();
        }else if(this.#send({jsonrpc:"2.0",id:value.id,error:{code:-32601,message:"Method not available"}})){
          // Never forward an agent-origin request to a local tool or grant policy. ACP permissions require a separate decision. https://agentclientprotocol.com/protocol/v1/prompt-turn
          if(this.#phase==="prompting")this.cancel();
        }
        return;
      }
      if(value.method!=="session/update"||this.#phase!=="prompting"||!plain(value.params)||value.params.sessionId!==this.#session||
        !plain(value.params.update)){this.#fault("protocol_error");return;}
      const update=value.params.update;
      if(update.sessionUpdate==="agent_thought_chunk"||update.sessionUpdate==="user_message_chunk")return;
      if(update.sessionUpdate!=="agent_message_chunk"||!plain(update.content)||update.content.type!=="text"||
        typeof update.content.text!=="string"){this.#fault("protocol_error");return;}
      if(this.#cancelRequested)return;
      const fragment=update.content.text,n=bytes(fragment);
      if(/[\uD800-\uDFFF]/u.test(fragment)||this.#visibleBytes+n>MAX_TEXT_BYTES){this.#fault("limit");return;}
      this.#visibleBytes+=n;
      try{this.#onDelta?.(fragment);}
      catch{this.#fault("consumer_error");}
      return;
    }
    const active=this.#pending;
    const result=Object.hasOwn(value,"result"),error=Object.hasOwn(value,"error");
    if(!active||value.id!==active.id||result===error){this.#fault("protocol_error");return;}
    clearTimeout(active.timer);this.#pending=null;
    if(error){
      if(!plain(value.error)||!integer(value.error.code)){this.#fault("protocol_error");active.reject(new AcpError("protocol_error",active.method==="session/prompt"));return;}
      const cancelled=active.method==="session/prompt"&&this.#cancelRequested&&value.error.code===-32800;
      if(cancelled){this.#phase="finished";active.resolve({stopReason:"cancelled"});return;}
      this.#fault("provider_error");active.reject(new AcpError("provider_error",active.method==="session/prompt"));return;
    }
    // Complete the phase synchronously before any following frame can be interpreted. Node invokes listeners synchronously. https://nodejs.org/api/events.html#asynchronous-vs-synchronous
    if(active.method==="session/prompt")this.#phase="finished";
    active.resolve(value.result);
  }

  async initialize():Promise<void>{
    if(this.#phase!=="fresh")throw new AcpError("invalid_state");
    this.#phase="initializing";
    const value=await this.#request("initialize",{protocolVersion:1,clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false},
      clientInfo:{name:"nimmee",title:"Nimmee",version:"0.1.0"}});
    this.#requireOpen();
    if(!plain(value)||value.protocolVersion!==1){this.#fault("unsupported_protocol");throw new AcpError("unsupported_protocol");}
    if(!Array.isArray(value.authMethods)){this.#protocol();}
    if(value.authMethods.length!==0){this.#fault("auth_required");throw new AcpError("auth_required");}
    if(!plain(value.agentCapabilities))this.#protocol();
    this.#phase="initialized";
  }
  async openSession():Promise<string>{
    if(this.#phase!=="initialized")throw new AcpError("invalid_state");
    this.#phase="opening";
    const value=await this.#request("session/new",{cwd:this.#options.cwd,mcpServers:[]});
    this.#requireOpen();
    if(!plain(value)||!token(value.sessionId))this.#protocol();
    this.#session=value.sessionId;this.#phase="ready";return this.#session;
  }
  async prompt(text:string,onDelta:(text:string)=>void):Promise<TurnResult>{
    if(this.#phase!=="ready"||this.#session===null)throw new AcpError("invalid_state");
    if(typeof text!=="string"||text.length===0||text.length>MAX_PROMPT_BYTES||bytes(text)>MAX_PROMPT_BYTES||
      /[\uD800-\uDFFF]/u.test(text)||typeof onDelta!=="function")throw new AcpError("invalid_input");
    const params={sessionId:this.#session,prompt:[{type:"text",text}]};
    if(bytes(JSON.stringify({jsonrpc:"2.0",id:this.#nextId,method:"session/prompt",params}))>MAX_FRAME_BYTES)throw new AcpError("invalid_input");
    this.#phase="prompting";this.#onDelta=onDelta;
    const value=await this.#request("session/prompt",params);
    this.#requireOpen();
    this.#onDelta=null;
    if(!plain(value)||!stop(value.stopReason))this.#protocol();
    const outcome={stopReason:value.stopReason,cancelRequested:this.#cancelRequested,visibleBytes:this.#visibleBytes,deniedRequests:this.#denied};
    this.close();return outcome;
  }
  cancel():boolean{
    if(this.#phase!=="prompting"||!this.#pending||!this.#session||this.#cancelRequested)return false;
    const now=performance.now();
    if(this.#expirePending(now))return false;
    this.#cancelRequested=true;
    clearTimeout(this.#pending.timer);
    this.#pending.deadline=Math.min(this.#pending.deadline,now+this.#options.cancelTimeoutMs);
    this.#pending.timer=setTimeout(()=>this.#fault("timeout"),Math.ceil(this.#pending.deadline-now));
    return this.#send({jsonrpc:"2.0",method:"session/cancel",params:{sessionId:this.#session}});
  }
  close(){this.#fault("connection_closed");}
}
