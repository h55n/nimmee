import type{View,DisplayRow,createMessagePresentation,Delivery}from"./model.ts";
type Model=ReturnType<typeof createMessagePresentation>;
const deliveryLabels:Record<Delivery,string>={queued:"Queued",sending:"Sending",sent:"Sent",delivered:"Delivered",received:"Received",failed:"Delivery failed"};
let sequence=0;
export function mountMessagePresentation(container:HTMLElement,model:Model){
  const doc=container.ownerDocument,id="nimmee-message-presentation-"+ ++sequence;
  const root=doc.createElement("section");root.className="nimmee-message-presentation";root.setAttribute("aria-label","Visible conversation messages");
  const zoneLabel=doc.createElement("label"),zone=doc.createElement("input");zone.id=id+"-zone";zoneLabel.htmlFor=zone.id;zoneLabel.textContent="Message time zone (IANA name)";
  zone.type="text";zone.autocomplete="off";zone.spellcheck=false;zone.maxLength=100;zone.placeholder="Asia/Kolkata";
  const resolvedZone=doc.createElement("p");resolvedZone.id=id+"-zone-status";zone.setAttribute("aria-describedby",resolvedZone.id);
  const status=doc.createElement("output");status.setAttribute("role","status");status.setAttribute("aria-live","polite");status.setAttribute("aria-atomic","true");
  const messages=doc.createElement("div");messages.className="message-groups";
  root.append(zoneLabel,zone,resolvedZone,status,messages);container.append(root);
  let latest=model.view();
  const rowNodes=new Map<string,HTMLElement>(),retryNodes=new Map<string,HTMLButtonElement>();
  function renderRow(row:DisplayRow,view:View){
    const article=doc.createElement("article");article.className=row.kind==="message"?"visible-message":"broken-message";
    article.tabIndex=-1;article.dataset.messageKey=row.key;rowNodes.set(row.key,article);
    if(row.kind==="message"){
      article.dataset.messageId=row.id;
      const header=doc.createElement("header");
      const author=doc.createElement("strong");author.textContent=row.author;author.dir="auto";
      const time=doc.createElement("time");time.dateTime=row.timestamp;time.textContent=row.localTime;time.title=row.timestamp;
      const indicators=doc.createElement("span");indicators.className="message-indicators";
      const delivery=doc.createElement("span");delivery.textContent=deliveryLabels[row.delivery];indicators.append(delivery);
      if(row.edited){const edited=doc.createElement("span");edited.textContent="Edited";indicators.append(edited);}
      header.append(author,time,indicators);
      const content=doc.createElement("p");content.className="message-text";content.dir="auto";content.textContent=row.text;
      article.append(header,content);
    }else{
      const title=doc.createElement("h3");title.textContent="Message unavailable";
      const detail=doc.createElement("p");detail.textContent=row.reason==="limit"?"This visible view reached its content limit.":"This message could not be displayed. Other messages are still available.";
      article.append(title,detail);
      if(row.recoverable&&row.id&&view.scope){
        const target=row.id,expected=view.scope;
        const retry=doc.createElement("button");retry.type="button";retry.textContent=row.pending?"Recovering message":"Retry message";
        retry.disabled=!row.canRetry;retry.dataset.retryKey=row.key;retryNodes.set(row.key,retry);
        retry.addEventListener("click",()=>{void model.recover(expected,target);});
        article.append(retry);
        if(!row.canRetry&&!row.pending){const note=doc.createElement("p");note.textContent="Recovery is unavailable while another attempt is pending or until a refreshed snapshot.";article.append(note);}
      }
    }
    return article;
  }
  function authorityKey(view:View){return view.scope?JSON.stringify([view.scope.viewer,view.scope.workspace,view.scope.thread,view.scope.revision]):"";}
  function update(view:View){
    const previous=authorityKey(latest),next=authorityKey(view);
    let focused:{key:string;preferRetry:boolean}|null=null;
    const active=doc.activeElement;
    if(active instanceof HTMLElement&&messages.contains(active)){
      const key=active.dataset.retryKey??active.dataset.messageKey??null;
      if(key!==null&&retryNodes.get(key)===active)focused={key,preferRetry:true};
      else if(key!==null&&rowNodes.get(key)===active)focused={key,preferRetry:latest.groups.some(g=>g.rows.some(r=>r.key===key&&r.kind==="broken"&&r.pending))};
    }
    if(previous!==next)focused=null;
    latest=view;
    if(zone.value!==view.enteredZone)zone.value=view.enteredZone;
    zone.setAttribute("aria-invalid",String(view.zoneError));
    resolvedZone.textContent=view.zone?("Displayed in "+view.zone+(view.zone!==view.enteredZone?" (entered: "+view.enteredZone+")":"")):"Use a named time zone such as Asia/Kolkata or UTC.";
    status.textContent=view.status;
    rowNodes.clear();retryNodes.clear();messages.replaceChildren();
    if(!view.groups.length){
      const empty=doc.createElement("p");empty.textContent=view.scope&&!view.zoneError?"No visible messages.":"No messages displayed.";messages.append(empty);return;
    }
    for(const group of view.groups){
      if(group.day===null){for(const row of group.rows)messages.append(renderRow(row,view));continue;}
      const section=doc.createElement("section");section.className="message-day";section.setAttribute("aria-label","Messages on "+group.day);
      const heading=doc.createElement("h3");heading.textContent=group.day;section.append(heading);
      for(const row of group.rows)section.append(renderRow(row,view));messages.append(section);
    }
    if(focused){
      const retry=focused.preferRetry?retryNodes.get(focused.key):undefined;
      if(retry&&!retry.disabled)retry.focus({preventScroll:true});else rowNodes.get(focused.key)?.focus({preventScroll:true});
    }
  }
  zone.addEventListener("input",()=>{const requested=zone.value;model.setZone(requested);const accepted=model.view().enteredZone;if(accepted!==requested)zone.value=accepted;});
  const unsubscribe=model.subscribe(update);
  return {dispose(){unsubscribe();root.remove();model.dispose();}};
}
