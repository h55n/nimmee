import {createReader, indexMessages, pageSize, createExcerptSelection, maxExcerptRecords, maxExcerptBytes, highlightResult} from "./reader-model.mjs";

const byId = id => document.getElementById(id);
const file = byId("file"), choose = byId("choose"), close = byId("close");
const authorFilter = byId("authorFilter"), query = byId("query"), role = byId("role"), files = byId("files");
const results = byId("results"), list = byId("messages"), notice = byId("notice");
const browse = byId("browse"), reviewPanel = byId("excerpt-review");
const selectionControls = byId("selection-controls"), selectionStatus = byId("selection-status"), selectionError = byId("selection-error");
const reader = createReader();
const hint = notice.textContent;
let messages = [], find = null, matches = [], page = 0, context = null;
let excerpt = null, selecting = false, selectionIssue = "", renderEpoch = 0, activeReview = null;
let mountedRows = new Map(), toolbar = null;
const downloadUrls = new Map();

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
const maxHighlightWork = 98304;
let remainingHighlightWork = maxHighlightWork, partialHighlight = false;
function marked(element, value, needle) {
  let offset = 0;
  const result = highlightResult(value,needle,remainingHighlightWork);
  remainingHighlightWork -= result.work;
  partialHighlight ||= result.partial;
  for (const [start,end] of result.ranges) {
    if (start > offset) element.append(document.createTextNode(value.slice(offset,start)));
    element.append(node("mark",value.slice(start,end)));
    offset = end;
  }
  if (offset < value.length) element.append(document.createTextNode(value.slice(offset)));
  return element;
}
function button(id, label, style = "outline") {
  const element = node("button",label,"button "+style);
  element.type = "button";
  element.id = id;
  return element;
}
function updateText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}
function browseActive() {
  return !!find && !!excerpt && !activeReview && !browse.hidden && !byId("reader").hidden;
}
function visibleIndices() {
  const total = context ? messages.length : matches.length;
  const start = page * pageSize, end = Math.min(total, start + pageSize);
  return context ? Array.from({length:Math.max(0,end-start)},(_,i)=>start+i) : matches.slice(start,end);
}
function ownedRow(row, index, source, epoch) {
  return browseActive() && source === excerpt && epoch === renderEpoch &&
    list.isConnected && row.parentElement === list && mountedRows.get(index) === row;
}
function ownedTool(control, source, epoch) {
  return browseActive() && source === excerpt && epoch === renderEpoch && toolbar?.source === source &&
    toolbar?.epoch === epoch && Object.values(toolbar).includes(control) &&
    control.isConnected && selectionControls.contains(control) && !control.disabled &&
    document.visibilityState !== "hidden";
}
function selectionSummary(stats) {
  if (!stats.count) return "0 selected · Up to " + maxExcerptRecords + " messages and " + (maxExcerptBytes/1024/1024) + " MiB.";
  return stats.count + (stats.count===1?" message selected":" messages selected") + " · " + stats.outsidePage +
    " outside this page · " + stats.outsideFilters + " outside filters";
}
function updateSelectionControls() {
  const stats = excerpt?.summary(visibleIndices(),matches);
  selectionStatus.hidden = !selecting;
  updateText(selectionStatus,selecting && stats ? selectionSummary(stats) : "");
  selectionError.hidden = !selectionIssue;
  updateText(selectionError,selectionIssue);
  if (toolbar?.review) toolbar.review.disabled = !stats?.count;
  if (toolbar?.clear) toolbar.clear.disabled = !stats?.count;
}
function renderSelectionControls() {
  selectionControls.replaceChildren();
  toolbar = null;
  if (!excerpt) return;
  const source = excerpt, epoch = renderEpoch;
  const mode = button("select-mode",selecting ? "Clear and exit selection" : "Select messages");
  toolbar = {source,epoch,mode};
  mode.addEventListener("click",()=>{
    if (!ownedTool(mode,source,epoch)) return;
    selecting = !selecting;
    if (!selecting) source.clear();
    selectionIssue = "";
    render();
    const target = selecting ? list.querySelector('input[data-excerpt-choice]') : toolbar?.mode;
    (target ?? toolbar?.mode)?.focus();
  });
  selectionControls.append(mode);
  if (selecting) {
    const clear = button("clear-selection","Clear selection");
    const review = button("review-selection","Review excerpt","primary");
    toolbar.clear = clear;
    toolbar.review = review;
    clear.addEventListener("click",()=>{
      if (!ownedTool(clear,source,epoch)) return;
      source.clear();
      selectionIssue = "";
      render();
      toolbar?.mode.focus({preventScroll:true});
    });
    review.addEventListener("click",()=>{
      if (ownedTool(review,source,epoch)) beginReview(review,source,epoch);
    });
    selectionControls.append(clear,review);
  }
  updateSelectionControls();
}

function showMatch(position) {
  if (!browseActive() || !Number.isInteger(position) || position < 0 || position >= matches.length) return;
  const index = matches[position];
  context = {index, position};
  page = Math.floor(index / pageSize);
  render();
  list.querySelector("[aria-current]")?.focus();
}

function messageRow(index, filtered, selected) {
  const item = messages[index], source = excerpt, epoch = renderEpoch;
  const row = node("li");
  row.value = index + 1;
  const byline = node("div", undefined, "byline");
  byline.id = "reader-byline-" + epoch + "-" + (index+1);
  const author = node("strong");
  const matching = matches.includes(index);
  author.append(marked(node("bdi"),item.author,matching ? authorFilter.value.trim() || query.value : ""));
  const at = node("time", item.at.slice(0, 10) + " · " + item.at.slice(11, 19) + " UTC");
  at.dateTime = item.at;
  byline.append(author, node("span", item.role === "member" ? "Member" : "Assistant"), at);
  row.append(byline, marked(node("div",undefined,"message"),item.text,matching ? query.value : ""));
  if (item.attachments?.length) {
    const details = node("details");
    details.append(node("summary", "Attachment metadata (" + item.attachments.length + ")"));
    for (const attachment of item.attachments) {
      const line = node("div", undefined, "file");
      line.append(node("bdi", attachment.name), " · " + attachment.mediaType + " · " + attachment.size + " bytes");
      details.append(line);
    }
    row.append(details);
  }
  if (selecting) {
    const label = node("label",undefined,"excerpt-choice");
    const checkbox = node("input");
    checkbox.type = "checkbox";
    checkbox.checked = selected.has(index);
    checkbox.setAttribute("data-excerpt-choice","");
    const labelText = node("span","Select message "+(index+1));
    labelText.id = "reader-choice-" + epoch + "-" + (index+1);
    checkbox.setAttribute("aria-labelledby",labelText.id+" "+byline.id);
    label.append(checkbox,labelText);
    row.classList.toggle("excerpt-selected",checkbox.checked);
    checkbox.addEventListener("change",()=>{
      if (!ownedRow(row,index,source,epoch) || !selecting || checkbox.parentElement!==label ||
        label.parentElement!==row || document.visibilityState==="hidden") return;
      const outcome = source.set(index,checkbox.checked);
      const stats = source.summary(visibleIndices(),matches);
      if (!stats) { clearFile(); choose.focus(); return; }
      checkbox.checked = stats.indices.includes(index);
      row.classList.toggle("excerpt-selected",checkbox.checked);
      selectionIssue = outcome === "capacity" ?
        "Selection limit reached. Keep at most 100 messages and 2 MiB of text. No selection changed." :
        outcome === "invalid" ? "This selection is no longer available." : "";
      updateSelectionControls();
    });
    row.append(label);
  }
  if (filtered) {
    const open = node("button", "Show in conversation", "button outline");
    open.type = "button";
    open.addEventListener("click", () => {
      if (!ownedRow(row,index,source,epoch) || open.parentElement!==row || document.visibilityState==="hidden") return;
      showMatch(matches.indexOf(index));
    });
    row.append(open);
  }
  if (context?.index === index) {
    row.setAttribute("aria-current", "true");
    row.tabIndex = -1;
  }
  return row;
}

function render() {
  if (!browseActive()) return;
  renderEpoch++;
  mountedRows = new Map();
  const total = context ? messages.length : matches.length;
  const start = page * pageSize, end = Math.min(total, start + pageSize);
  const filtered = !context && !!(query.value.trim() || authorFilter.value.trim() || role.value !== "all" || files.checked);
  byId("context").hidden = !context;
  if (context) {
    byId("position").textContent = "Match " + (context.position + 1) + " of " + matches.length;
    byId("earlier").disabled = context.position === 0;
    byId("later").disabled = context.position + 1 === matches.length;
  }
  const count = total === 1 ? "1" : (start + 1) + "–" + end + " of " + total;
  results.textContent = total ? (context ? "Conversation · " : "") + count +
    (filtered ? " matching" : "") + (total === 1 ? " message" : " messages") : messages.length ? "No matches. Try a different filter." : "This transcript is empty.";
  remainingHighlightWork = maxHighlightWork;
  partialHighlight = false;
  const fragment = document.createDocumentFragment();
  const stats = excerpt.summary(visibleIndices(),matches);
  const selected = new Set(stats?.indices ?? []);
  for (const index of visibleIndices()) {
    const row = messageRow(index,filtered,selected);
    mountedRows.set(index,row);
    fragment.append(row);
  }
  list.replaceChildren(fragment);
  if (partialHighlight) results.textContent += " · Some matches are not highlighted; filters are unchanged.";
  byId("prev").disabled = page === 0;
  byId("next").disabled = end >= total;
  byId("page").textContent = total ? (page + 1) + " / " + Math.ceil(total / pageSize) : "";
  renderSelectionControls();
}
function update() {
  if (activeReview) { leaveReview(activeReview); return; }
  if (!browseActive()) return;
  context = null;
  page = 0;
  matches = find(query.value, role.value, files.checked, authorFilter.value);
  selectionIssue = "";
  render();
}
function resetFilters() {
  authorFilter.value = "";
  query.value = "";
  role.value = "all";
  files.checked = false;
}
function releaseUrl(url) {
  const timer = downloadUrls.get(url);
  if (timer !== undefined) window.clearTimeout(timer);
  downloadUrls.delete(url);
  try { URL.revokeObjectURL(url); } catch {}
}
function invalidateReview() {
  activeReview?.source.invalidateReview();
  activeReview = null;
  reviewPanel.replaceChildren();
  reviewPanel.hidden = true;
  browse.hidden = false;
}
function clearFile() {
  reader.close();
  invalidateReview();
  excerpt?.dispose();
  excerpt = null;
  selecting = false;
  selectionIssue = "";
  renderEpoch++;
  mountedRows.clear();
  toolbar = null;
  for (const url of downloadUrls.keys()) releaseUrl(url);
  selectionControls.replaceChildren();
  selectionStatus.textContent = selectionError.textContent = "";
  selectionStatus.hidden = selectionError.hidden = true;
  messages = [];
  find = null;
  matches = [];
  context = null;
  page = 0;
  file.value = "";
  resetFilters();
  list.replaceChildren();
  results.textContent = byId("page").textContent = "";
  byId("reader").hidden = close.hidden = true;
  choose.textContent = "Open transcript";
  notice.textContent = hint;
  notice.removeAttribute("data-error");
}
function activeControl(session, control) {
  return activeReview === session && session.source === excerpt && session.epoch === renderEpoch &&
    !reviewPanel.hidden && browse.hidden && reviewPanel.isConnected &&
    control.isConnected && reviewPanel.contains(control) && document.visibilityState!=="hidden";
}
function leaveReview(session) {
  if (activeReview!==session || session.source!==excerpt) return;
  const focus = session.origin;
  const saved = session.saved;
  invalidateReview();
  query.value = saved.query;
  authorFilter.value = saved.authorFilter;
  role.value = saved.role;
  files.checked = saved.files;
  if (focus.isConnected && toolbar?.review===focus && !focus.disabled) focus.focus({preventScroll:true});
  else results.focus({preventScroll:true});
  window.scrollTo(0,saved.scroll);
}
function requestDownload(session) {
  const {source,prepared,download,ack,status} = session;
  if (!activeControl(session,download) || download.disabled) return;
  const exact = source.consume(prepared,ack ? ack.checked : false);
  if (!exact) { download.disabled = true; updateText(status,"This review is no longer current. Go back and review again."); return; }
  download.disabled = true;
  if (ack) ack.disabled = true;
  let url, link;
  try {
    link = node("a");
    if (!("download" in link) || typeof URL.createObjectURL !== "function" || typeof URL.revokeObjectURL !== "function") throw Error("Download unavailable");
    url = URL.createObjectURL(new Blob([exact.text],{type:"text/plain;charset=utf-8"}));
    downloadUrls.set(url,window.setTimeout(()=>releaseUrl(url),1500));
    link.href = url;
    link.download = exact.filename;
    link.hidden = true;
    document.body.append(link);
    link.click();
    updateText(status,"Download requested. Check your browser's downloads.");
  } catch {
    if (url) releaseUrl(url);
    updateText(status,"Could not request a local download. Go back and review again.");
  } finally { link?.remove(); }
  status.focus({preventScroll:true});
}
function beginReview(origin, source, epoch) {
  if (!browseActive() || source !== excerpt || epoch !== renderEpoch) return;
  const prepared = source.prepare(visibleIndices(),matches);
  if (!prepared) return;
  const session = {
    source,prepared,epoch,origin,
    saved:{query:query.value,authorFilter:authorFilter.value,role:role.value,files:files.checked,scroll:window.scrollY},
    ack:null,download:null,status:null
  };
  const header = node("div",undefined,"review-header");
  const heading = node("h2","Review excerpt");
  heading.tabIndex = -1;
  heading.id = "review-heading";
  const back = button("review-back","Back to transcript");
  header.append(heading,back);
  const counts = node("p",selectionSummary(prepared.counts)+" · "+prepared.byteLength.toLocaleString("en-US")+" bytes","review-counts");
  const privacy = node("p","Unverified local file · Text only. Attachment metadata and internal identifiers are omitted. Selected text can still contain private details. This excerpt is not an authenticated Nimmee export.","review-notice");
  const label = node("h3","Exact download text");
  label.id = "review-text-heading";
  const preview = node("pre",prepared.text,"excerpt-preview");
  preview.id = "review-text";
  preview.tabIndex = 0;
  preview.setAttribute("role","region");
  preview.setAttribute("aria-labelledby",label.id);
  reviewPanel.replaceChildren(header,counts,privacy,label,preview);
  if (prepared.counts.outsideEither>0) {
    const label = node("label",undefined,"review-confirm");
    const ack = node("input");
    ack.type = "checkbox";
    ack.id = "ack-hidden";
    session.ack = ack;
    label.append(ack,node("span","Include all "+prepared.counts.count+" reviewed messages, including "+
      prepared.counts.outsideEither+" outside this page or current filters."));
    reviewPanel.append(label);
    ack.addEventListener("change",()=>{
      if (!activeControl(session,ack)) return;
      session.download.disabled = !ack.checked || !source.current(prepared);
    });
  }
  const actions = node("div",undefined,"review-actions");
  const download = button("download-excerpt","Download reviewed excerpt","primary");
  download.disabled = prepared.counts.outsideEither>0;
  const status = node("p","","download-status");
  status.id = "download-status";
  status.tabIndex = -1;
  status.setAttribute("role","status");
  status.setAttribute("aria-live","polite");
  session.download = download;
  session.status = status;
  actions.append(download,status);
  reviewPanel.append(actions);
  activeReview = session;
  browse.hidden = true;
  reviewPanel.hidden = false;
  back.addEventListener("click",()=>{
    if (activeControl(session,back)) leaveReview(session);
  });
  download.addEventListener("click",()=>requestDownload(session));
  heading.focus();
  window.scrollTo(0,0);
}

choose.onclick = () => {
  if (activeReview) leaveReview(activeReview);
  file.click();
};
file.onchange = async () => {
  const chosen = file.files[0];
  if (!chosen) return;
  clearFile();
  notice.textContent = "Reading on this device…";
  close.hidden = false;
  try {
    const loaded = await reader.open(chosen);
    if (!loaded) return;
    messages = loaded;
    excerpt = createExcerptSelection(messages);
    find = indexMessages(messages);
    choose.textContent = "Open another";
    notice.textContent = "Local file · Read-only source · Attachment contents are not included.";
    byId("reader").hidden = false;
    update();
    query.focus();
  } catch {
    clearFile();
    notice.dataset.error = "";
    notice.textContent = "Could not read this file. " + hint;
    choose.focus();
  }
};
close.onclick = () => { clearFile(); choose.focus(); };
byId("reset").onclick = () => {
  if (!browseActive()) return;
  resetFilters(); update(); query.focus();
};
authorFilter.oninput = query.oninput = role.onchange = files.onchange = update;
byId("earlier").onclick = () => { if (browseActive()&&context) showMatch(context.position - 1); };
byId("later").onclick = () => { if (browseActive()&&context) showMatch(context.position + 1); };
byId("back").onclick = () => {
  if (!browseActive() || !context) return;
  const index = context.index;
  page = Math.floor(context.position / pageSize);
  context = null;
  render();
  mountedRows.get(index)?.querySelector("button")?.focus();
};
for (const [id, delta] of [["prev", -1], ["next", 1]]) {
  byId(id).onclick = () => {
    if (!browseActive() || byId(id).disabled) return;
    page += delta; render(); results.focus();
  };
}
window.addEventListener("pagehide",clearFile);
window.addEventListener("pageshow",event=>{if(event.persisted)clearFile();});
