import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {brokerFixture,open,scope} from '../skill-registry/fixture.ts';
import type {CurrentSkillPinInspectionAuthority,SkillPinInspectionBinding,SkillPinInspectionRequest} from '../skill-pin-inspection/index.ts';
import type {Pin,SkillDocument,SkillReviewBroker,Target} from '../skill-registry/registry.ts';
import {startInspectionFixture} from './server.ts';

export const original:SkillDocument=Object.freeze({
  title:'Fictional <b>Field Notes</b> · नमस्ते',
  markdown:[
    '# Synthetic notes · café 😀',
    '<script>window.syntheticEffect=true</script>',
    '<img src="https://example.test/skill-fixture.png">',
    '<iframe src="https://example.test/skill-fixture.html"></iframe>',
    '[Reference](https://example.test/skill-fixture)',
    '[Command](javascript:window.syntheticEffect=true)',
    'A'.repeat(380),
  ].join('\r\n'),
  declaredTools:Object.freeze(['notes.read','draft.preview']),
});
export const newer:SkillDocument=Object.freeze({
  title:'Different registry version',markdown:'SYNTHETIC_UNSELECTED_VERSION_CANARY',declaredTools:Object.freeze([]),
});
const binding:SkillPinInspectionBinding=Object.freeze({
  ...scope,agent:'fixture-private-agent-a',skill:'fixture-private-skill',registryRef:'fixture-private-registry',selectionRevision:'fixture-private-selection',
});
const otherAgent='fixture-private-agent-b';
export const forbiddenDisplay=Object.freeze([...Object.values(binding).filter(value=>typeof value==='string'),otherAgent]);

export function createFixture(){
  const folder=mkdtempSync(join(tmpdir(),'nimmee-pinned-inspector-'));
  const path=join(folder,'skills.sqlite'),review=brokerFixture();
  const reads:Target[]=[],phases:SkillPinInspectionRequest['phase'][]=[];
  let proof=true,pinRead=true,versionRead=true,driftNext=false,disposed=false;
  const broker:SkillReviewBroker={
    current(s,target){
      if(target.kind.startsWith('read'))reads.push(target);
      return review.broker.current(s,target)&&(
        target.kind==='readHead'?false:
        target.kind==='readPin'?pinRead:
        target.kind==='readVersion'?versionRead:true
      );
    },
    approved:review.broker.approved,
  };
  const writer=open(path,broker);
  const first=review.edit(writer.registry,{kind:'version',skill:binding.skill,expected:null,document:original}).result;
  const selected=review.edit(writer.registry,{kind:'pin',skill:binding.skill,agent:binding.agent,expected:null,digest:first.digest,enabled:true}).result;
  let pin:Pin={revision:selected.revision,digest:selected.digest,enabled:true};
  const latest=review.edit(writer.registry,{kind:'version',skill:binding.skill,expected:{revision:first.revision,digest:first.digest},document:newer}).result;
  review.edit(writer.registry,{kind:'pin',skill:binding.skill,agent:otherAgent,expected:null,digest:latest.digest,enabled:true});
  const borrower=open(path,broker);
  function changePin(digest:string,enabled:boolean){
    const result=review.edit(writer.registry,{kind:'pin',agent:binding.agent,skill:binding.skill,expected:pin,digest,enabled}).result;
    pin={revision:result.revision,digest:result.digest,enabled};
  }
  function currentProof(request:SkillPinInspectionRequest):CurrentSkillPinInspectionAuthority{
    phases.push(request.phase);
    if(driftNext&&request.phase==='before-recheck'){
      driftNext=false;
      changePin(latest.digest,false);
    }
    return Object.freeze({
      binding,registry:borrower.registry,phase:request.phase,pin:request.pin===null?null:Object.freeze({...pin}),
      selected:proof,inspect:proof,readPin:true,readVersion:request.pin===null?null:true,
    });
  }
  const parent=Object.freeze({registry:borrower.registry,selection:binding,currentProof});
  return Object.freeze({
    start:()=>startInspectionFixture(parent),
    evidence:()=>['version','head','pin','receipt'].map(table=>writer.db.prepare('SELECT * FROM main.'+table+' ORDER BY 1,2,3').all()),
    setProof(value:boolean){proof=value;},
    setPinRead(value:boolean){pinRead=value;},
    setVersionRead(value:boolean){versionRead=value;},
    setEnabled(value:boolean){changePin(pin.digest,value);},
    movePinDuringNextRead(){driftNext=true;},
    get pin(){return Object.freeze({...pin});},
    get reads(){return reads.slice();},
    get phases(){return phases.slice();},
    get versionDigests(){return [first.digest,latest.digest];},
    dispose(){
      if(disposed)return;
      disposed=true;
      try{try{borrower.db.close();}finally{writer.db.close();}}finally{rmSync(folder,{recursive:true,force:true});}
    },
  });
}
