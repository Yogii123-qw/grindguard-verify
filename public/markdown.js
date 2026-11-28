/**
 * Tiny allowlisted Markdown-to-HTML renderer for AI-generated explanations.
 *
 * Scope (deliberate subset, no dependencies, no DOM needed):
 * - bold (**text**), italic (*text*), inline code (`code`)
 * - fenced code blocks (```lang ... ```)
 * - unordered (- item) and ordered (1. item) lists
 * - links [text](https://...) (https only, see isSafeUrl)
 * - GFM tables (| a | b | / |---|---| / | 1 | 2 |)
 * - paragraphs (blank-line separated, single newline becomes <br>)
 * - ATX heading markers (# ...) degrade to a bold paragraph (no h1-h6 tags)
 *
 * Safety rules (all three are enforced here and covered by tests):
 * 1. Only allowlisted tags are ever emitted: strong, em, code, pre, ul,
 *    ol, li, a, table, thead, tbody, tr, th, td, p, br. Everything else
 *    in the input is escaped, never passed through.
 * 2. Links are https-only with rel="noopener noreferrer" target="_blank".
 *    Any other scheme (javascript:, data:, http:, relative) renders as
 *    plain link text with no anchor at all.
 * 3. No raw HTML pass-through, no event-handler attributes, no style,
 *    no script/iframe/object/embed. Code content is always escaped.
 */

const ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

function isPrivateIPv4Literal(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 255) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

function isPrivateIpLiteral(host) {
  const lower = host.toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(lower)) return isPrivateIPv4Literal(lower);
  if (!lower.includes(":")) return false;
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4Literal(mapped[1]);
  const hexMapped = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const part1 = parseInt(hexMapped[1], 16);
    const part2 = parseInt(hexMapped[2], 16);
    const ipv4 = [
      (part1 >> 8) & 0xff,
      part1 & 0xff,
      (part2 >> 8) & 0xff,
      part2 & 0xff,
    ].join(".");
    return isPrivateIPv4Literal(ipv4);
  }
  if (lower === "::1" || lower === "::") return true;
  if (lower.startsWith("fe80:")) return true;
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
  if (lower.startsWith("2001:db8:")) return true;
  return false;
}

/**
 * Validate a URL for use in an <a href>. Only absolute https URLs whose
 * host is a public IP literal or a hostname are allowed. No DNS lookup
 * happens at render time; a hostname is allowed and the link still
 * carries rel="noopener noreferrer".
 */
export function isSafeUrl(url) {
  if (typeof url !== "string" || url === "") return false;
  if (/[\s\x00-\x1f\x7f]/.test(url)) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  if (host === "" || host.toLowerCase() === "localhost") return false;
  return !isPrivateIpLiteral(host);
}

// Placeholders guard extracted code spans and links while the rest of the
// text is escaped and inline-formatted. \u0000 never appears in AI text.
function makePlaceholders() {
  const items = [];
  return {
    store(html) {
      items.push(html);
      return "\u0000" + (items.length - 1) + "\u0000";
    },
    restore(text) {
      // Restore repeatedly: a stored anchor can itself contain an
      // earlier placeholder (for example a code span inside a link
      // label), and one replace pass does not rescan inserted text.
      // Indices only ever point backwards, so this always terminates.
      let prev;
      let next = text;
      do {
        prev = next;
        next = prev.replace(/\u0000(\d+)\u0000/g, (_, index) => items[Number(index)]);
      } while (next !== prev);
      return next;
    },
  };
}

// Links are found by scanning, not by regex, so destinations with
// balanced parentheses (javascript:alert(1)) are consumed as one
// destination and neutralised, instead of leaking a trailing ")".
// The label is parsed with the same placeholder store, so a code span
// inside a label survives the recursion.
function extractLinks(text, ph) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("[", i);
    if (open === -1) {
      out += text.slice(i);
      break;
    }
    const closeBracket = text.indexOf("]", open + 1);
    if (closeBracket === -1 || text[closeBracket + 1] !== "(") {
      out += text.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    let j = closeBracket + 2;
    let depth = 1;
    let dest = "";
    let closed = false;
    while (j < text.length) {
      const ch = text[j];
      if (ch === "\n") break;
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          closed = true;
          break;
        }
      }
      dest += ch;
      j++;
    }
    if (!closed) {
      out += text.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    const label = text.slice(open + 1, closeBracket);
    if (!isSafeUrl(dest)) {
      out += ph.store(parseInline(label, ph));
    } else {
      out += ph.store(
        '<a href="' +
          escapeHtml(dest) +
          '" rel="noopener noreferrer" target="_blank">' +
          parseInline(label, ph) +
          "</a>"
      );
    }
    i = j + 1;
  }
  return out;
}

function parseInline(text, sharedPlaceholders) {
  const ph = sharedPlaceholders || makePlaceholders();
  // Code spans first: their content is escaped and never parsed.
  let working = String(text).replace(/`([^`\n]+)`/g, (_, code) => {
    return ph.store("<code>" + escapeHtml(code) + "</code>");
  });
  // Links next, on the raw URL (before escaping mangles query strings).
  working = extractLinks(working, ph);
  // Escape everything that is left, then bold and italic.
  working = escapeHtml(working);
  working = working.replace(/\*\*([^*]+)\*\*/g, (_, inner) => "<strong>" + inner + "</strong>");
  working = working.replace(/\*([^*]+)\*/g, (_, inner) => "<em>" + inner + "</em>");
  return sharedPlaceholders ? working : ph.restore(working);
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  if (!/^\|.*\|$/.test(trimmed)) return false;
  const cells = trimmed.slice(1, -1).split("|");
  return cells.length > 0 && cells.every((cell) => /^[\s:-]+$/.test(cell) && cell.includes("-"));
}

function splitTableRow(line) {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

function renderTable(lines) {
  const header = splitTableRow(lines[0]);
  const body = lines.slice(1).map(splitTableRow);
  let html = "<table><thead><tr>";
  for (const cell of header) html += "<th>" + parseInline(cell) + "</th>";
  html += "</tr></thead><tbody>";
  for (const row of body) {
    html += "<tr>";
    for (const cell of row) html += "<td>" + parseInline(cell) + "</td>";
    html += "</tr>";
  }
  html += "</tbody></table>";
  return html;
}

function isFence(line) {
  return line.trimStart().startsWith("```");
}

function fenceLanguage(line) {
  const lang = line.trimStart().slice(3).trim();
  return /^[a-z0-9-]+$/i.test(lang) ? lang : "";
}

/**
 * Convert a Markdown subset string to sanitized HTML. Only allowlisted
 * tags are emitted; all other input is escaped. Returns "" for empty
 * or non-string input.
 */
export function renderAiMarkdown(md) {
  if (typeof md !== "string" || md.trim() === "") return "";
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    // Fenced code block.
    if (isFence(line)) {
      const lang = fenceLanguage(line);
      const code = [];
      i++;
      while (i < lines.length && !isFence(lines[i])) {
        code.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // closing fence
      const cls = lang ? ' class="language-' + escapeHtml(lang) + '"' : "";
      out.push("<pre><code" + cls + ">" + escapeHtml(code.join("\n")) + "</code></pre>");
      continue;
    }
    // Table: header row + separator row + at least zero body rows.
    if (
      line.trim().startsWith("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const rows = [line];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(lines[i]);
        i++;
      }
      out.push(renderTable(rows));
      continue;
    }
    // ATX heading marker degrades to a bold paragraph (no heading tags).
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      out.push("<p><strong>" + parseInline(heading[1].trim()) + "</strong></p>");
      i++;
      continue;
    }
    // Unordered list.
    if (/^[-*]\s+\S/.test(line.trim())) {
      const items = [];
      while (i < lines.length && /^[-*]\s+\S/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ""));
        i++;
      }
      out.push("<ul>" + items.map((item) => "<li>" + parseInline(item) + "</li>").join("") + "</ul>");
      continue;
    }
    // Ordered list.
    if (/^\d+[.)]\s+\S/.test(line.trim())) {
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+\S/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ""));
        i++;
      }
      out.push("<ol>" + items.map((item) => "<li>" + parseInline(item) + "</li>").join("") + "</ol>");
      continue;
    }
    // Paragraph: consecutive non-blank lines that start no other block.
    const para = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !isFence(lines[i]) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !/^[-*]\s+\S/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+\S/.test(lines[i].trim()) &&
      !(lines[i].trim().startsWith("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      para.push(lines[i]);
      i++;
    }
    const inline = parseInline(para.join("\n"));
    out.push("<p>" + inline.split("\n").join("<br>") + "</p>");
  }
  return out.join("");
}
