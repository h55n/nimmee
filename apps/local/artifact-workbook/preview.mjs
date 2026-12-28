import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import ts from "typescript";
import {createWorkbookFixture,sampleSource} from "./fixture.ts";
const files=new Map();
for(const [route,file,type] of [
  ["/","../../../packages/ui/table/workbook/preview.html","text/html; charset=utf-8"],
  ["/preview.css","../../../packages/ui/table/workbook/preview.css","text/css; charset=utf-8"],
  ["/client.ts","../../../packages/ui/table/workbook/client.ts","text/javascript; charset=utf-8"],
  ["/view.ts","../../../packages/ui/table/workbook/view.ts","text/javascript; charset=utf-8"],
  ["/presentation.ts","../../../packages/ui/table/presentation.ts","text/javascript; charset=utf-8"],
]){
  const source=readFileSync(new URL(file,import.meta.url),"utf8");
  files.set(route,{type,body:file.endsWith(".ts")?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});
}
const security={"Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
export async function startPreview(){
  const f=createWorkbookFixture();let server;
  try{
    const first=await f.add(sampleSource,"selected");
    const other=await f.add(JSON.stringify({sheets:[{id:"replacement",title:"Replacement workbook",columns:["Value"],rows:[["New authorized selection"]]}]}),"replacement");
    f.select(first.id);
    let host="",origin="";
    server=createServer((req,res)=>{
      if(req.method!=="GET"||req.headers.host!==host||(req.headers.origin!==undefined&&req.headers.origin!==origin)){
        res.writeHead(404,security).end();return;
      }
      if(req.url==="/workbook"){
        try{const value=f.read();if(!value)throw new Error("unavailable");const body=JSON.stringify(value);
          res.writeHead(200,{...security,"Content-Type":"application/json; charset=utf-8","Content-Length":Buffer.byteLength(body)}).end(body);}
        catch{res.writeHead(404,security).end();}return;
      }
      const file=files.get(req.url);
      if(!file){res.writeHead(404,security).end();return;}
      res.writeHead(200,{...security,"Content-Type":file.type,"Content-Length":Buffer.byteLength(file.body)}).end(file.body);
    });
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
    host=`127.0.0.1:${server.address().port}`;origin=`http://${host}`;
    return {url:origin+"/",setEnabled(value){f.setEnabled(value);},selectOther(){f.select(other.id);},reopen(){f.reopen();},
      close:()=>new Promise((resolve,reject)=>{server.close(error=>{try{f.close();}catch(e){reject(e);return;}error?reject(error):resolve();});server.closeAllConnections();})};
  }catch(error){server?.close();f.close();throw error;}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const preview=await startPreview();process.stdout.write(`Synthetic artifact workbook: ${preview.url}\n`);}
