import {decodeCandidateReview,providerName,type CandidateReview,type ProviderName,type ProviderSummary,type AttemptState} from './model.ts';
const names:Record<ProviderName,string>={codex:'Codex',claude:'Claude',gemini:'Gemini',opencode:'OpenCode',ollama:'Ollama'};
const summaries:Record<ProviderSummary,string>={'candidate-found':'Candidate found','no-candidate':'No candidate found',indeterminate:'Indeterminate'};
const states:Record<AttemptState,string>={candidate:'Regular file with execute mode',missing:'Missing','not-executable':'No execute mode','unsafe-file':'Unsafe file type',inaccessible:'Inaccessible','root-unavailable':'Root unavailable'};
let sequence=0;
export function mountProviderCandidateReview(container:HTMLElement,inspect:()=>Promise<unknown>){
  const doc=container.ownerDocument;
  function element<K extends keyof HTMLElementTagNameMap>(tag:K,content?:string){const e=doc.createElement(tag);if(content!==undefined)e.textContent=content;return e;}
  const section=element('section');section.className='candidate-review';section.setAttribute('aria-label','Local provider candidates');
  const title=element('h2','Local provider candidates');
  const policy=element('p','Check only the providers and locations already approved by the local host. A candidate is not proof of installation or permission to launch. This does not run, install or connect to a provider.');
  const button=element('button','Check current candidates');button.type='button';button.className='candidate-check';
  const status=element('p','No candidate check yet.');status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.setAttribute('aria-atomic','true');
  const controls=element('div');controls.className='candidate-filter';controls.hidden=true;
  const label=element('label','Filter checked providers');
  const select=element('select');select.id='candidate-filter-'+ ++sequence;label.htmlFor=select.id;controls.append(label,select);
  const result=element('section');result.setAttribute('aria-label','Provider candidate results');result.className='candidate-results';result.hidden=true;
  section.append(title,policy,button,status,controls,result);container.append(section);
  let active=true,busy=false;
  let current:Extract<CandidateReview,{kind:'inventory'}>|undefined;
  function clear(){current=undefined;select.replaceChildren();select.disabled=true;controls.hidden=true;result.replaceChildren();result.hidden=true;}
  function draw(){
    result.replaceChildren();if(!current)return;
    const choice=select.value;
    const providers=choice==='all'?current.providers:current.providers.filter(p=>p.provider===choice);
    result.append(element('p','Version: unverified · Connection: untested'));
    if(providers.length===0){result.append(element('p','No checked providers match.'));return;}
    for(const provider of providers){
      const card=element('article');card.className='candidate-card';
      const heading=element('h3',names[provider.provider]);
      const summary=element('p',summaries[provider.state]);summary.dataset.state=provider.state;
      const details=element('details');details.append(element('summary','Inspection details'));
      const list=element('ul');
      for(const attempt of provider.attempts){const row=element('li');row.append(element('strong',`Approved root ${attempt.root+1} · ${attempt.source==='custom'?'Custom selection':'Documented name'}`),element('span',states[attempt.state]));list.append(row);}
      details.append(list);card.append(heading,summary,details);result.append(card);
    }
  }
  function display(value:CandidateReview){
    if(value.kind==='denied'){status.textContent='The selected inspection is not currently authorized. No result is shown.';return;}
    if(value.kind==='unsupported-host'){status.textContent='Candidate inspection is unsupported on this host.';return;}
    if(value.kind==='unavailable'){status.textContent='Candidate inspection is unavailable. Check again when ready.';return;}
    current=value;const all=element('option','All checked providers');all.value='all';select.append(all);
    for(const provider of value.providers){const option=element('option',names[provider.provider]);option.value=provider.provider;select.append(option);}
    select.value='all';select.disabled=false;controls.hidden=false;result.hidden=false;
    status.textContent='Candidate metadata checked. Version is unverified. Connection is untested.';draw();
  }
  async function check(){
    if(!active||busy)return;
    busy=true;button.setAttribute('aria-disabled','true');section.setAttribute('aria-busy','true');clear();status.textContent='Checking approved candidates…';
    try{const raw=await inspect();if(!active)return;const value=decodeCandidateReview(raw);if(active)display(value??{kind:'unavailable'});}
    catch{if(active)display({kind:'unavailable'});}
    finally{if(active){busy=false;button.removeAttribute('aria-disabled');section.removeAttribute('aria-busy');}}
  }
  function filter(){if(!active||busy||!current)return;if(select.value!=='all'&&(!providerName(select.value)||!current.providers.some(p=>p.provider===select.value)))select.value='all';draw();}
  const run=()=>{void check();};
  button.addEventListener('click',run);select.addEventListener('change',filter);
  clear();
  return {dispose(){if(!active)return;active=false;clear();button.removeEventListener('click',run);select.removeEventListener('change',filter);section.remove();}};
}
