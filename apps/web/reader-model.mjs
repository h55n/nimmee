export const maxBytes = 8 * 1024 * 1024;
export const pageSize = 20;
const encoder = new TextEncoder();
const validatedTranscripts = new WeakSet();

function requireValid(ok) {
  if (!ok) throw Error("Unsupported transcript");
}

function shape(value, keys) {
  requireValid(value && typeof value === "object" && !Array.isArray(value));
  const names = Object.keys(value);
  requireValid(names.length === keys.length && keys.every((key, index) => names[index] === key));
}

function literal(value, limit, multiline = false) {
  requireValid(typeof value === "string" && value.length <= limit && encoder.encode(value).length <= limit);
  requireValid(!(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ud800-\udfff]/u :
    /[\u0000-\u001f\u007f\ud800-\udfff]/u).test(value));
  if (!multiline) requireValid(value.length > 0);
}

function numberString(value) {
  requireValid(typeof value === "string" && /^[1-9]\d{0,18}$/.test(value));
  const number = BigInt(value);
  requireValid(number <= 9223372036854775807n);
  return number;
}

function metadata(file) {
  shape(file, ["name", "mediaType", "size"]);
  literal(file.name, 512);
  requireValid(!/[\\/]/.test(file.name) && file.name !== "." && file.name !== "..");
  literal(file.mediaType, 127);
  requireValid(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(file.mediaType));
  requireValid(Number.isSafeInteger(file.size) && file.size >= 0);
  Object.freeze(file);
}

export function decodeTranscript(bytes) {
  requireValid(bytes instanceof Uint8Array && bytes.byteLength <= maxBytes);
  const source = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes);
  const doc = JSON.parse(source);
  shape(doc, ["version", "attachmentPolicy", "messages"]);
  requireValid(doc.version === 1 && ["omit", "metadata"].includes(doc.attachmentPolicy));
  requireValid(Array.isArray(doc.messages) && doc.messages.length <= 5000);
  const ids = new Set();
  const fields = ["id", "ordinal", "revision", "at", "role", "author", "text"];
  if (doc.attachmentPolicy === "metadata") fields.push("attachments");
  let last = 0n, files = 0;
  for (const item of doc.messages) {
    shape(item, fields);
    literal(item.id, 1024);
    requireValid(Array.from(item.id).length <= 256 && !ids.has(item.id));
    ids.add(item.id);
    const position = numberString(item.ordinal);
    requireValid(position > last);
    last = position;
    numberString(item.revision);
    requireValid(typeof item.at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(item.at));
    requireValid(new Date(item.at).toISOString() === (item.at.length === 20 ? item.at.slice(0,-1) + ".000Z" : item.at));
    requireValid(item.role === "member" || item.role === "assistant");
    literal(item.author, 512);
    literal(item.text, 65536, true);
    if (doc.attachmentPolicy === "metadata") {
      requireValid(Array.isArray(item.attachments) && item.attachments.length <= 16);
      files += item.attachments.length;
      requireValid(files <= 8192);
      item.attachments.forEach(metadata);
      Object.freeze(item.attachments);
    }
    Object.freeze(item);
  }
  requireValid(JSON.stringify(doc) + "\n" === source);
  const messages = Object.freeze(doc.messages);
  validatedTranscripts.add(messages);
  return messages;
}

export function createReader() {
  let generation = 0;
  function close() { generation++; }
  async function open(file) {
    const ticket = ++generation;
    try {
      requireValid(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= maxBytes);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (ticket !== generation) return null;
      requireValid(bytes.length === file.size);
      return decodeTranscript(bytes);
    } catch {
      if (ticket !== generation) return null;
      throw Error("Choose an original Nimmee JSON export up to 8 MiB.");
    }
  }
  return {open, close};
}

const fold = value => value.normalize("NFKC").toLowerCase().replaceAll("ς", "σ");

export function indexMessages(messages) {
  const entries = messages.map(({author, text}) => [fold(author), fold(text)]);
  return function find(query, role, withFiles, authorQuery = "") {
    requireValid(typeof query === "string" && query.length <= 120);
    requireValid(["all", "member", "assistant"].includes(role));
    requireValid(typeof authorQuery === "string" && authorQuery.length <= 120);
    const authorNeedle = fold(authorQuery.trim());
    const needle = fold(query.trim());
    const matches = [];
    messages.forEach((item, i) => {
      if (role !== "all" && item.role !== role) return;
      if (withFiles && !item.attachments?.length) return;
      const [author, text] = entries[i];
      if (author.includes(authorNeedle) && (text.includes(needle) || (!authorNeedle && author.includes(needle)))) matches.push(i);
    });
    return matches;
  };
}

export const maxExcerptRecords = 100;
export const maxExcerptBytes = 2 * 1024 * 1024;
export const excerptFilename = "nimmee-transcript-excerpt.txt";

function escaped(value, body) {
  const parts = [];
  for (const char of value) {
    if (char === "\\") parts.push("\\\\");
    else if (body && char === "\n") parts.push("\n");
    else if (char === "\n") parts.push("\\n");
    else if (char === "\r") parts.push("\\r");
    else if (char === "\t") parts.push("\\t");
    else if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(char)) {
      const code = char.codePointAt(0);
      if (code >= 0xd800 && code <= 0xdfff) throw Error("Unsupported literal text");
      parts.push("\\u{" + code.toString(16).toUpperCase() + "}");
    } else parts.push(char);
  }
  return parts.join("");
}

function excerptRecord(item) {
  const parts = ["  Role: " + (item.role === "member" ? "Member" : "Assistant") +
    "\n  Author: " + escaped(item.author, false) + "\n  UTC: " + item.at + "\n  Body:\n"];
  for (const line of escaped(item.text, true).split("\n")) parts.push("  | " + line + "\n");
  parts.push("\n");
  const text = parts.join("");
  return Object.freeze({ text, byteLength: encoder.encode(text).byteLength });
}
function serializeExcerpt(records, indices) {
  let byteLength = 0;
  const parts = [];
  function add(part, size = encoder.encode(part).byteLength) {
    if (size > maxExcerptBytes - byteLength) return false;
    byteLength += size;
    parts.push(part);
    return true;
  }
  if (!add("Nimmee local transcript excerpt\nUnverified source; not an authenticated Nimmee export.\n" +
    "Selected messages: " + indices.length + ". Attachment metadata and internal identifiers omitted.\n" +
    "Literal text: body lines begin with two spaces, | and a space. Backslashes and control characters are escaped.\n\n")) return null;
  for (let n = 0; n < indices.length; n++) {
    const record = records.get(indices[n]);
    if (!record || !add("Message " + (n+1) + "\n") || !add(record.text,record.byteLength)) return null;
  }
  return Object.freeze({ text: parts.join(""), byteLength });
}

function indexSet(values, length, limit) {
  if (!Array.isArray(values) || values.length > limit) return null;
  const seen = new Set();
  for (const i of values) {
    if (!Number.isInteger(i) || i < 0 || i >= length || seen.has(i)) return null;
    seen.add(i);
  }
  return seen;
}

export function createExcerptSelection(decoded) {
  if (!validatedTranscripts.has(decoded)) throw Error("Choose a validated transcript first");
  let messages = decoded;
  let indices = [];
  let records = new Map();
  let revision = 0;
  let candidate = null;
  let prepared = null;
  function set(index, include) {
    if (!messages || !Number.isInteger(index) || index < 0 || index >= messages.length || typeof include !== "boolean") {
      prepared = null;
      return "invalid";
    }
    if (indices.includes(index) === include) return "unchanged";
    if (revision === Number.MAX_SAFE_INTEGER) { dispose(); return "invalid"; }
    prepared = null;
    const next = include ? [...indices, index].sort((a,b)=>a-b) : indices.filter(i=>i!==index);
    if (next.length > maxExcerptRecords) return "capacity";
    const nextRecords = new Map(records);
    if (include) nextRecords.set(index,excerptRecord(messages[index]));
    else nextRecords.delete(index);
    const text = next.length ? serializeExcerpt(nextRecords, next) : null;
    if (next.length && !text) return "capacity";
    records = nextRecords;
    indices = next;
    candidate = text;
    revision++;
    return "changed";
  }
  function clear() {
    prepared = null;
    if (indices.length && revision < Number.MAX_SAFE_INTEGER) revision++;
    indices = [];
    records.clear();
    candidate = null;
  }
  function summary(visible, matching) {
    if (!messages) return null;
    const page = indexSet(visible, messages.length, pageSize);
    const filter = indexSet(matching, messages.length, messages.length);
    if (!page || !filter) return null;
    return Object.freeze({
      count: indices.length, byteLength: candidate?.byteLength ?? 0,
      outsidePage: indices.filter(i=>!page.has(i)).length,
      outsideFilters: indices.filter(i=>!filter.has(i)).length,
      outsideEither: indices.filter(i=>!page.has(i)||!filter.has(i)).length,
      indices: Object.freeze([...indices]), revision
    });
  }
  function prepare(visible, matching) {
    prepared = null;
    const counts = summary(visible, matching);
    if (!counts || !candidate || !counts.count) return null;
    prepared = Object.freeze({ ...candidate, counts, filename: excerptFilename });
    return prepared;
  }
  function current(review) {
    return messages !== null && prepared !== null && review === prepared && prepared.counts.revision === revision;
  }
  function consume(review, acknowledged) {
    if (!current(review) || (review.counts.outsideEither > 0 && acknowledged !== true)) return null;
    const exact = prepared;
    prepared = null;
    return exact;
  }
  function dispose() {
    clear();
    messages = null;
  }
  return {
    set, clear, summary, prepare, current, consume,
    invalidateReview() { prepared = null; },
    dispose
  };
}

export const maxHighlightRanges = 64;

export function highlightRanges(value, query) {
  return highlightResult(value,query).ranges;
}

export function highlightResult(value, query, limit = Infinity) {
  const needle = fold(query.trim());
  if (!needle || !value) return {ranges:[],partial:false,work:0};
  const canonical = fold(value);
  if (!canonical.includes(needle)) return {ranges:[],partial:false,work:0};
  const ascii = /^[\x00-\x7f]*$/u.test(value) && !value.includes("\r\n");
  const work = Math.max(value.length*(ascii?1:2),canonical.length);
  if (work > limit) return {ranges:[],partial:true,work:0};
  if (ascii) {
    return {...findRanges(canonical,needle,i=>i,i=>i+1),work};
  }
  if (typeof Intl.Segmenter !== "function") return {ranges:[],partial:true,work};
  const segmenter = new Intl.Segmenter(undefined, {granularity:"grapheme"});
  const parts = [], starts = [], ends = [];
  let position=0;
  for (const char of value) {
    const part = fold(char);
    parts.push(part);
    for(let i=0;i<part.length;i++){starts.push(position);ends.push(position+char.length);}
    position+=char.length;
  }
  let mapped;
  if(parts.join("")===canonical) mapped=findRanges(canonical,needle,i=>starts[i],i=>ends[i]);
  else {
    const decomposedParts=[],offsets=[];
    position=0;
    for(const char of value){
      const part=char.normalize("NFKD");
      decomposedParts.push(part);
      for(let i=0;i<part.length;i++)offsets.push([position,position+char.length]);
      position+=char.length;
    }
    const decomposed=decomposedParts.join(""),folded=[],decomposedStarts=[],decomposedEnds=[];
    for(const {segment,index} of segmenter.segment(decomposed)){
      const part=fold(segment);
      const start=offsets[index][0],end=offsets[index+segment.length-1][1];
      folded.push(part);
      for(let i=0;i<part.length;i++){decomposedStarts.push(start);decomposedEnds.push(end);}
    }
    if(folded.join("")!==canonical)return {ranges:[],partial:true,work};
    mapped=findRanges(canonical,needle,i=>decomposedStarts[i],i=>decomposedEnds[i]);
  }
  const segments=segmenter.segment(value),expanded=[];
  for(const [start,end] of mapped.ranges){
    const first=segments.containing(start),last=segments.containing(end-1);
    if(!first||!last)return {ranges:[],partial:true,work};
    const left=first.index,right=last.index+last.segment.length,previous=expanded.at(-1);
    if(previous&&left<=previous[1])previous[1]=Math.max(previous[1],right);
    else expanded.push([left,right]);
  }
  return {ranges:expanded,partial:mapped.partial,work};
}
function findRanges(haystack,needle,startAt,endAt) {
  const ranges = [];
  let from = 0;
  while (from < haystack.length) {
    const at = haystack.indexOf(needle,from);
    if (at < 0) break;
    const start = startAt(at), end = endAt(at+needle.length-1);
    const last = ranges.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1],end);
    else if (ranges.length < maxHighlightRanges) ranges.push([start,end]);
    else return {ranges,partial:true};
    from = at + 1;
  }
  return {ranges,partial:false};
}
