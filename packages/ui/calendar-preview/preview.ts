import { createCalendarPreview } from "./model.ts";
import { mountCalendarPreview } from "./view.ts";
const model=createCalendarPreview({rule:{kind:"weekly",isoWeekday:"7",time:"02:30"},zone:"America/New_York",afterUtc:"2024-03-03T07:29:00.000Z"});
mountCalendarPreview(document.querySelector<HTMLElement>("#calendar")!,model);
model.calculate();
