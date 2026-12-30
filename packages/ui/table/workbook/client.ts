import {mountWorkbook} from "./view.ts";
const target=document.querySelector<HTMLElement>("#workbook")!;
const view=mountWorkbook(target,async()=>{
  const response=await fetch("/workbook",{cache:"no-store"});
  return response.ok?await response.json():null;
});
void view.refresh();
