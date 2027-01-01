import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import ts from "typescript";

const files=new Map([
  ["/",["preview.html","text/html; charset=utf-8"]],
  ["/theme.css",["../theme.css","text/css; charset=utf-8"]],
  ["/preview.css",["preview.css","text/css; charset=utf-8"]],
  ...["preview.ts","model.ts","view.ts"].map(name=>["/"+name,[name,"text/javascript; charset=utf-8"]]),
].map(([route,[name,type]])=>{
  const source=readFileSync(new URL(name,import.meta.url),"utf8");
  return [route,{type,body:name.endsWith(".ts")?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source}];
}));
export async function startPreview(){
  let host="";
  const server=createServer((request,response)=>{
    const file=files.get(request.url);
    if(request.method!=="GET"||request.headers.host!==host||!file){
      response.writeHead(404,{"content-type":"text/plain; charset=utf-8"}).end("Not found");return;
    }
    response.writeHead(200,{"content-type":file.type,"content-security-policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'","cache-control":"no-store","x-content-type-options":"nosniff"}).end(file.body);
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
  host="127.0.0.1:"+server.address().port;
  return {url:"http://"+host+"/",close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const preview=await startPreview();process.stdout.write("Synthetic mention preview: "+preview.url+"\n");
}
