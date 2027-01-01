import type {Readable,Writable} from "node:stream";
import {LocalJournal,type FaultPoint,type RunView} from "../src/journal.ts";
import {FakeNoteProvider,digest,intentDigest} from "../src/fake-provider.ts";
import {JournalError} from "../src/database.ts";
import {parseCommand,parseVersioned,v1,WireError} from "../../../packages/contracts/v1/wire.ts";
import {BoundedLines,ConsoleError,MAX_TEXT,MAX_DECISION,safeLine} from "./input.ts";
import {SCOPE,paths,createMarker,readMarker,verifyResume,uuid} from "./storage.ts";

const PAGE=16,MAX_PAGES=8;
type Emit=(value:unknown)=>Promise<void>;
type Marker=ReturnType<typeof readMarker>;

function proof(journal:LocalJournal,run:RunView,marker:Marker){
  const approval=run.approval;
  if(!approval)throw new ConsoleError("review_unavailable");
  const effect=parseVersioned(v1.effect,journal.effectPreview(run.id));
  if(effect.workspaceId!==SCOPE.workspace||effect.runId!==run.id||effect.grantRevision!=="1"||effect.policyRevision!=="1"||
    effect.intent.accountId!=="demo-account"||effect.intent.destination!==SCOPE.conversation||effect.intent.maxChargeMicroUsd!=="0"||
    effect.intent.attachmentDigests.length!==0||effect.intent.preconditions.resourceId!==marker.messageId||effect.intent.preconditions.resourceVersion!=="1"||
    effect.id!==digest([SCOPE.workspace,run.id,"demo.deliver",approval.digest])||effect.intentDigest!==approval.digest||intentDigest(approval.intent)!==approval.digest||JSON.stringify(effect.intent)!==JSON.stringify(approval.intent))
    throw new ConsoleError("review_mismatch");
  const pages:unknown[][]=[];let after="0",version:string|undefined;
  for(let index=0;index<MAX_PAGES;index++){
    const events=journal.events(after,PAGE);
    for(const event of events){
      if(event.workspaceId!==SCOPE.workspace||event.traceId!==run.id)throw new ConsoleError("fixture_scope_mismatch");
      if(event.type==="run.waiting"&&event.aggregate.kind==="run"&&event.aggregate.id===run.id&&event.data.approvalId===approval.id){
        if(version!==undefined)throw new ConsoleError("ambiguous_review");
        version=event.aggregate.version;
      }
      after=event.seq;
    }
    if(events.length)pages.push(events.map(e=>({sequence:e.seq,kind:e.type,at:e.at,version:e.aggregate.version})));
    if(events.length<PAGE)break;
    if(index===MAX_PAGES-1)throw new ConsoleError("journal_page_limit");
  }
  if(!version||!/^([1-9][0-9]{0,15})$/.test(version)||!Number.isFinite(Date.parse(approval.expiresAt))||
    (run.state==="waiting"&&run.version!==version))throw new ConsoleError("review_version_mismatch");
  const token=digest([SCOPE.workspace,SCOPE.owner,SCOPE.conversation,SCOPE.agent,marker.messageId,marker.appendRequestId,run.id,
    version,approval.id,approval.expiresAt,effect.id,effect.intentDigest,effect.grantRevision,effect.policyRevision]);
  return {effect,version,approvalId:approval.id,expiresAt:approval.expiresAt,token,requestId:"review-"+token,pages};
}
function receiptState(provider:FakeNoteProvider,run:RunView,review:ReturnType<typeof proof>){
  const receipt=provider.lookup(review.effect.id,review.effect.intentDigest);
  if((run.state==="succeeded"&&run.effect!=="applied")||(run.effect==="applied"&&(!receipt||receipt!==run.receipt)))throw new ConsoleError("receipt_mismatch");
  if(run.effect==="none"&&receipt)throw new ConsoleError("unexpected_provider_receipt");
  const count=provider.countNotes();if(count!==(receipt?1:0))throw new ConsoleError("fixture_provider_scope_mismatch");
  return {runId:run.id,state:run.state,version:run.version,effect:run.effect,journalReceipt:run.receipt??null,
    providerReceipt:receipt??null,providerNotes:count};
}
function parseArgs(args:readonly string[]){
  if(args.length===1&&args[0]==="new")return {mode:"new" as const};
  if(args.length===2&&args[0]==="resume"&&uuid(args[1]))return {mode:"resume" as const,runId:args[1]};
  throw new ConsoleError("usage_new_or_resume_run_id");
}
function errorCode(error:unknown){
  return error instanceof ConsoleError||error instanceof JournalError||error instanceof WireError?error.code:"fixture_failure";
}

export async function runConsole(args:readonly string[],input:Readable,output:Writable,testFault?:(point:FaultPoint)=>void):Promise<number>{
  const lines=new BoundedLines(input);
  const outputError=()=>{};output.on("error",outputError);
  let journal:LocalJournal|undefined,provider:FakeNoteProvider|undefined;
  const emit:Emit=value=>new Promise((resolve,reject)=>output.write(safeLine(value),error=>error?reject(error):resolve()));
  try{
    const command=parseArgs(args);
    let files=paths(command.mode),marker:Marker,run:RunView;
    if(command.mode==="new"){
      await emit({type:"input",prompt:"Enter one line of synthetic note text.",maxBytes:MAX_TEXT});
      const text=await lines.read(MAX_TEXT);
      if(text===null){await emit({type:"closed",state:"no_run"});return 0;}
      if(!text.trim())throw new ConsoleError("invalid_text");
      files=paths("new");
      provider=new FakeNoteProvider(files.provider);
      journal=new LocalJournal(files.journal,SCOPE.workspace,SCOPE.owner,{fault:testFault});
      marker=createMarker(files.marker,provider.id);
      const body=parseCommand(1,"append",{id:marker.messageId,parts:[{kind:"text",text}],mentions:[SCOPE.agent]});
      run=journal.create(SCOPE.conversation,marker.appendRequestId,body);
      await emit({type:"created",runId:run.id,messageId:marker.messageId,appendRequestId:marker.appendRequestId});
    }else{
      marker=readMarker(files.marker);
      verifyResume(files,marker);
      provider=new FakeNoteProvider(files.provider);
      if(provider.id!==marker.providerId)throw new ConsoleError("wrong_fixture_provider");
      journal=new LocalJournal(files.journal,SCOPE.workspace,SCOPE.owner,{fault:testFault});
      run=journal.get(command.runId);
    }
    if(run.state==="queued"&&!run.approval)run=journal.advance(run.id,provider);
    const review=proof(journal,run,marker);
    const current=receiptState(provider,run,review);
    for(const [index,page] of review.pages.entries())await emit({type:"private_journal_page",index:index+1,entries:page});
    await emit({type:"review",scope:SCOPE,runId:run.id,messageId:marker.messageId,appendRequestId:marker.appendRequestId,reviewVersion:review.version,approvalId:review.approvalId,expiresAt:review.expiresAt,
      effect:review.effect,proof:review.token,decisionRequestId:review.requestId,current,
      choices:["approve_once "+review.token,"deny "+review.token]});
    const line=await lines.read(MAX_DECISION);
    if(line===null){await emit({type:"closed",...current});return 0;}
    const match=/^(approve_once|deny) ([0-9a-f]{64})$/.exec(line);
    if(!match||match[2]!==review.token)throw new ConsoleError("review_proof_required");
    const latest=journal.get(run.id);
    if(proof(journal,latest,marker).token!==review.token)throw new ConsoleError("review_changed");
    receiptState(provider,latest,review);
    const decision=parseCommand(1,"decision",{decision:match[1],intentDigest:review.effect.intentDigest});
    journal.decideCommand(run.id,review.requestId,review.version,review.approvalId,decision);
    run=journal.get(run.id);
    if(decision.decision==="approve_once"){
      if(run.state==="queued"&&run.approval?.status==="approved")run=journal.advance(run.id,provider);
      else if(run.effect==="dispatching"&&run.state==="running"){
        if(!provider.lookup(review.effect.id,review.effect.intentDigest))throw new ConsoleError("delivery_unresolved_no_retry");
        run=journal.advance(run.id,provider);
      }
    }
    await emit({type:"result",...receiptState(provider,run,review)});
    return 0;
  }catch(error){
    try{await emit({type:"error",code:errorCode(error)});}catch{}
    return 1;
  }finally{
    let cleanupFailed=false;
    try{journal?.close();}catch{cleanupFailed=true;}
    try{provider?.close();}catch{cleanupFailed=true;}
    try{await lines.close();}catch{cleanupFailed=true;}
    if(cleanupFailed){try{await emit({type:"error",code:"fixture_cleanup_failed"});}catch{}return 1;}
  }
}
