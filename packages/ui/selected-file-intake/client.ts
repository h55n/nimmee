import {mountSelectedFileIntake} from './view.ts';
import type {UploadReview} from '../../../apps/local/selected-file-intake/index.ts';
const token=document.querySelector<HTMLMetaElement>('meta[name="fixture-token"]')?.content;if(!token)throw new Error('Synthetic fixture unavailable');
async function send(review:UploadReview,bytes:Uint8Array):Promise<unknown>{
 const r=await fetch('/commit',{method:'POST',headers:{'x-fixture-token':token!,'content-type':'application/octet-stream','x-reviewed-key':review.requestKey,'x-reviewed-length':String(review.length),'x-reviewed-sha':review.digest,'x-reviewed-type':review.contentType},body:new Uint8Array(bytes).buffer,credentials:'omit',cache:'no-store',redirect:'error'});
 if(!r.ok||r.headers.get('content-type')!=='application/json; charset=utf-8')throw new Error('Fixture response unavailable');return r.json();
}
const host=document.querySelector<HTMLElement>('#file-panel');if(!host)throw new Error('Synthetic fixture unavailable');mountSelectedFileIntake(host,{commit:send});
