export const maxBytes = 8 * 1024 * 1024;
export const pageSize = 20;
const encoder = new TextEncoder();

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
  return Object.freeze(doc.messages);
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
