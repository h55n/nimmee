import {mountConversationPresentation} from './view.ts';
import type {SettingsCommand} from '../../../apps/local/conversation-presentation-settings/index.ts';
const token=document.querySelector<HTMLMetaElement>('meta[name="fixture-token"]')?.content;if(!token)throw new Error('Synthetic fixture unavailable');
async function send(path:string,body?:SettingsCommand):Promise<unknown>{
  const headers:Record<string,string>={'x-fixture-token':token!};if(body!==undefined)headers['content-type']='application/json';
  const r=await fetch(path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error'});
  if(!r.ok||r.headers.get('content-type')!=='application/json; charset=utf-8')throw new Error('Fixture response unavailable');return r.json();
}
const host=document.querySelector<HTMLElement>('#settings-panel');if(!host)throw new Error('Synthetic fixture unavailable');
const panel=mountConversationPresentation(host,{read:()=>send('/state'),apply:q=>send('/action',q)});void panel.read();
