import type {Readable} from "node:stream";

export const MAX_TEXT=8192,MAX_DECISION=96;
const MAX_INPUT=MAX_TEXT+MAX_DECISION+4;
export class ConsoleError extends Error {
  readonly code:string;
  constructor(code:string){super(code);this.name="ConsoleError";this.code=code;}
}
export class BoundedLines {
  #iterator:AsyncIterator<unknown>;
  #chunk:Buffer=Buffer.alloc(0);
  #offset=0;
  #total=0;
  constructor(stream:Readable){this.#iterator=stream[Symbol.asyncIterator]();}
  async read(limit:number):Promise<string|null>{
    if(limit!==MAX_TEXT&&limit!==MAX_DECISION)throw new ConsoleError("invalid_limit");
    const line=Buffer.alloc(limit+1);let used=0;
    while(true){
      if(this.#offset===this.#chunk.length){
        const next=await this.#iterator.next();
        if(next.done)return null;
        if(!Buffer.isBuffer(next.value))throw new ConsoleError("invalid_input");
        this.#total+=next.value.length;
        if(this.#total>MAX_INPUT)throw new ConsoleError("input_too_large");
        this.#chunk=next.value;this.#offset=0;
        if(!this.#chunk.length)continue;
      }
      const end=this.#chunk.indexOf(10,this.#offset);
      const stop=end===-1?this.#chunk.length:end;
      const count=stop-this.#offset;
      if(count+used>line.length)throw new ConsoleError("input_too_large");
      this.#chunk.copy(line,used,this.#offset,stop);used+=count;this.#offset=stop;
      if(used===limit+1&&line[used-1]!==13)throw new ConsoleError("input_too_large");
      if(end===-1)continue;
      this.#offset++;
      const length=used>0&&line[used-1]===13?used-1:used;
      if(length>limit)throw new ConsoleError("input_too_large");
      try{return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(line.subarray(0,length));}
      catch{throw new ConsoleError("invalid_utf8");}
    }
  }
  async close(){await this.#iterator.return?.();}
}
export function safeLine(value:unknown):string{
  return JSON.stringify(value).replace(/[\u007f-\u009f\p{Cf}\u2028\u2029]/gu,character=>
    character.split("").map(unit=>"\\u"+unit.charCodeAt(0).toString(16).padStart(4,"0")).join(""))+"\n";
}
