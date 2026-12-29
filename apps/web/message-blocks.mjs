export function parseMessageBlocks(text) {
  const lines=text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/gu)??[];
  const lineBody=line=>line.replace(/\r\n$|[\r\n]$/u,"");
  const blocks=[];let plain="";
  function flush(){if(plain){blocks.push({kind:"text",text:plain});plain="";}}
  const marker=line=>/^(?:([-+*]) |([1-9][0-9]{0,8})\. )(.+)$/u.exec(line);
  for(let i=0;i<lines.length;){
    const line=lineBody(lines[i]);
    const opener=/^(`{3,})([A-Za-z0-9_+-]{0,32})[ \t]*$/u.exec(line);
    if(opener){
      let end=i+1;
      for(;end<lines.length;end++){
        const close=/^(`{3,})[ \t]*$/u.exec(lineBody(lines[end]));
        if(close&&close[1].length>=opener[1].length)break;
      }
      if(end===lines.length){plain+=lines.slice(i).join("");break;}
      flush();blocks.push({kind:"code",language:opener[2],text:lines.slice(i+1,end).join("")});i=end+1;continue;
    }
    if(/^\s*(?:`{3,}|~{3,})/u.test(line)){plain+=lines.slice(i).join("");break;}
    if(line.startsWith("> ")){
      flush();const parts=[];
      while(i<lines.length&&lineBody(lines[i]).startsWith("> "))parts.push(lines[i++].slice(2));
      blocks.push({kind:"quote",text:parts.join("")});continue;
    }
    const matched=marker(line);
    if(matched){
      flush();const kind=matched[2]?"ol":"ul",items=[];
      while(i<lines.length){
        const next=marker(lineBody(lines[i]));
        if(!next||(next[2]?"ol":"ul")!==kind)break;
        items.push({text:next[3],...(next[2]?{ordinal:Number(next[2])}:{})});i++;
      }
      blocks.push({kind,items});continue;
    }
    plain+=lines[i++];
  }
  flush();return blocks;
}
function make(tag,text){const element=document.createElement(tag);if(text!==undefined)element.textContent=text;return element;}
function paragraph(text){const p=make("p",text);p.dir="auto";return p;}
export function renderMessageBlocks(message,isCurrent){
  const container=make("div");container.className="message-blocks";let ordinal=0;
  for(const block of parseMessageBlocks(message.text)){
    if(block.kind==="text"){container.append(paragraph(block.text));continue;}
    if(block.kind==="quote"){
      const quote=make("blockquote");quote.append(paragraph(block.text));container.append(quote);continue;
    }
    if(block.kind==="ul"||block.kind==="ol"){
      const list=make(block.kind);
      if(block.kind==="ol")list.start=block.items[0].ordinal;
      for(const item of block.items){const li=make("li",item.text);li.dir="auto";if(block.kind==="ol")li.value=item.ordinal;list.append(li);}
      container.append(list);continue;
    }
    ordinal++;
    const group=make("div"),header=make("div"),label=make("span",block.language?"Code · "+block.language:"Code block"),copy=make("button","Copy code"),pre=make("pre"),code=make("code",block.text),status=make("p");
    group.className="message-code";header.className="message-code-header";
    copy.type="button";copy.className="button outline message-code-copy";copy.id="message-code-"+message.id+"-"+ordinal;
    copy.setAttribute("aria-label","Copy code block "+ordinal);pre.id="message-code-content-"+message.id+"-"+ordinal;pre.tabIndex=0;pre.dir="auto";pre.setAttribute("aria-label","Code block "+ordinal);
    status.className="message-code-status";status.setAttribute("role","status");
    let copying=false;
    copy.addEventListener("click",async event=>{
      if(!event.isTrusted||copying||!copy.isConnected||!isCurrent())return;
      copying=true;status.textContent="";
      let copied=false;
      try{await navigator.clipboard.writeText(block.text);copied=true;}catch{}
      copying=false;
      if(!copy.isConnected||!isCurrent())return;
      status.textContent=copied?"Code copied.":"Couldn’t copy. Select the code and copy it manually.";
    });
    header.append(label,copy);pre.append(code);group.append(header,pre,status);container.append(group);
  }
  return container;
}
