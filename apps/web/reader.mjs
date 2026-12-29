import {createReader, indexMessages, pageSize} from "./reader-model.mjs";

const byId = id => document.getElementById(id);
const file = byId("file"), choose = byId("choose"), close = byId("close");
const authorFilter = byId("authorFilter"), query = byId("query"), role = byId("role"), files = byId("files");
const results = byId("results"), list = byId("messages"), notice = byId("notice");
const reader = createReader();
const hint = notice.textContent;
let messages = [], find = null, matches = [], page = 0, context = null;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function showMatch(position) {
  if (!Number.isInteger(position) || position < 0 || position >= matches.length) return;
  const index = matches[position];
  context = {index, position};
  page = Math.floor(index / pageSize);
  render();
  list.querySelector("[aria-current]")?.focus();
}

function messageRow(index, filtered) {
  const item = messages[index];
  const row = node("li");
  row.value = index + 1;
  const byline = node("div", undefined, "byline");
  const author = node("strong");
  author.append(node("bdi", item.author));
  const at = node("time", item.at.slice(0, 10) + " · " + item.at.slice(11, 19) + " UTC");
  at.dateTime = item.at;
  byline.append(author, node("span", item.role === "member" ? "Member" : "Assistant"), at);
  row.append(byline, node("div", item.text, "message"));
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
  if (filtered) {
    const button = node("button", "Show in conversation", "button outline");
    button.type = "button";
    button.addEventListener("click", () => {
      if (!row.isConnected) return;
      showMatch(matches.indexOf(index));
    });
    row.append(button);
  }
  if (context?.index === index) {
    row.setAttribute("aria-current", "true");
    row.tabIndex = -1;
  }
  return row;
}

function render() {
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
  const fragment = document.createDocumentFragment();
  for (let i = start; i < end; i++) fragment.append(messageRow(context ? i : matches[i], filtered));
  list.replaceChildren(fragment);
  byId("prev").disabled = page === 0;
  byId("next").disabled = end >= total;
  byId("page").textContent = total ? (page + 1) + " / " + Math.ceil(total / pageSize) : "";
}

function update() {
  if (!find) return;
  context = null;
  page = 0;
  matches = find(query.value, role.value, files.checked, authorFilter.value);
  render();
}

function resetFilters() {
  authorFilter.value = "";
  query.value = "";
  role.value = "all";
  files.checked = false;
}

function clear() {
  reader.close();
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

choose.onclick = () => file.click();
file.onchange = async () => {
  const chosen = file.files[0];
  if (!chosen) return;
  clear();
  notice.textContent = "Reading on this device…";
  close.hidden = false;
  try {
    const loaded = await reader.open(chosen);
    if (!loaded) return;
    messages = loaded;
    find = indexMessages(messages);
    choose.textContent = "Open another";
    notice.textContent = "Read-only · Attachment contents are not included.";
    byId("reader").hidden = false;
    update();
    query.focus();
  } catch {
    clear();
    notice.dataset.error = "";
    notice.textContent = "Could not read this file. " + hint;
    choose.focus();
  }
};
close.onclick = () => { clear(); choose.focus(); };
byId("reset").onclick = () => { resetFilters(); update(); query.focus(); };
authorFilter.oninput = query.oninput = role.onchange = files.onchange = update;
byId("earlier").onclick = () => { if (context) showMatch(context.position - 1); };
byId("later").onclick = () => { if (context) showMatch(context.position + 1); };
byId("back").onclick = () => {
  if (!context) return;
  const index = context.index;
  page = Math.floor(context.position / pageSize);
  context = null;
  render();
  list.querySelector('li[value="' + (index + 1) + '"] button')?.focus();
};
for (const [id, delta] of [["prev", -1], ["next", 1]]) {
  byId(id).onclick = () => { page += delta; render(); results.focus(); };
}
window.addEventListener("pagehide", clear);
