// Small, safe Markdown renderer for notes. All text is HTML-escaped first and
// links are limited to http(s), mailto and relative URLs. Covers headings,
// paragraphs, emphasis, code, quotes, lists (incl. task lists), tables, rules,
// links, images and [[wiki links]]. Task checkboxes carry data-line (their
// source line) so the preview can tick them off.
//
// Every tag inline() makes is set aside at once (stash) and put back at the very end, so no later
// rule can work inside a tag, and nothing a note contains can end up in another tag's attributes.
// Pictures from other sites are not loaded by themselves: that would tell the site who reads the
// note. They show as a button that loads them (data-img, see notes.js).

const esc = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const safeUrl = (u) => {
  const raw = u.replace(/&amp;/g, "&").trim();
  // Browsers drop control characters and spaces from URLs, so "\x01javascript:" would run as
  // javascript: – a link with any of them is never made.
  if (/[\u0000-\u0020\u007f-\u009f]/.test(raw)) return false;
  return /^(https?:|mailto:|#|\/|\.\/)/i.test(raw) || !/^[a-z][a-z0-9+.-]*:/i.test(raw);
};

/** The name of the other site a picture would come from, or "" when it is ours. */
function otherSite(u) {
  const here = globalThis.location?.origin?.startsWith("http") ? location.origin : "https://here.invalid";
  try {
    const url = new URL(u.replace(/&amp;/g, "&"), here);
    return url.origin === here ? "" : esc(url.host || url.protocol);
  } catch { return ""; }
}

function inline(text, opts) {
  const tags = [];
  const stash = (html) => `\u0001${tags.push(html) - 1}\u0001`;
  // Pull out code spans first so their contents are not formatted.
  const codes = [];
  let s = text.replace(/[\u0000\u0001]/g, "").replace(/`([^`]+)`/g, (_, c) => {
    codes.push(c);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = esc(s);
  // What goes into an attribute: plain text only, no tags set aside earlier.
  const attr = (v) => v.replace(/\u0001\d+\u0001/g, "").replace(/\u0000(\d+)\u0000/g, (_, i) => esc(codes[+i])).trim();
  s = s
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, target, label) =>
      `${stash(`<a href="#" data-note="${attr(target)}">`)}${label || target}${stash("</a>")}`)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, u) => {
      const src = attr(u), name = attr(alt);
      if (!safeUrl(src)) return alt;
      const site = !opts.externalImages && otherSite(src);
      return stash(site
        ? `<button type="button" class="ext-img" data-img="${src}" data-alt="${name}">${(opts.loadLabel ?? ((s) => `Load picture from ${s}`))(site)}</button>`
        : `<img src="${src}" alt="${name}">`);
    })
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => {
      const href = attr(u);
      return safeUrl(href) ? `${stash(`<a href="${href}" target="_blank" rel="noopener noreferrer">`)}${t}${stash("</a>")}` : t;
    })
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/__(?=\S)([\s\S]*?\S)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>")
    .replace(/==(?=\S)([\s\S]*?\S)==/g, "<mark>$1</mark>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[+i])}</code>`)
    .replace(/\u0001(\d+)\u0001/g, (_, i) => tags[+i]);
}

const splitRow = (line) =>
  line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

// top: tasks get data-line (their source line) so the preview can tick them off.
function render(src, top = true, opts = {}) {
  const line1 = (t) => inline(t, opts);
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [];
  let list = null; // { type: "ul"|"ol" }
  let blank = 0; // blank lines since the last text

  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(line1).join("<br>")}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list.type}>`);
    list = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;

    // One blank line separates blocks as usual; every further one is kept as an empty line.
    if (!line.trim()) { flushPara(); closeList(); blank++; continue; }
    if (out.length) for (; blank > 1; blank--) out.push('<p class="blank"><br></p>');
    blank = 0;

    if ((m = line.match(/^\s*(```|~~~)\s*([\w+-]*)\s*$/))) {
      flushPara(); closeList();
      const fence = m[1];
      const buf = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence)) buf.push(lines[i]);
      const cls = m[2] ? ` class="language-${esc(m[2])}"` : "";
      out.push(`<pre><code${cls}>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }
    if ((m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) {
      flushPara(); closeList();
      const n = m[1].length;
      out.push(`<h${n}>${line1(m[2])}</h${n}>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara(); closeList(); out.push("<hr>"); continue;
    }
    if (/^\s*>/.test(line)) {
      flushPara(); closeList();
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      i--;
      out.push(`<blockquote>${render(buf.join("\n"), false, opts)}</blockquote>`);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      flushPara(); closeList();
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(splitRow(lines[i++]));
      i--;
      out.push(
        "<table><thead><tr>" + head.map((c) => `<th>${line1(c)}</th>`).join("") + "</tr></thead><tbody>" +
        rows.map((r) => "<tr>" + r.map((c) => `<td>${line1(c)}</td>`).join("") + "</tr>").join("") +
        "</tbody></table>"
      );
      continue;
    }
    if ((m = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/))) {
      flushPara();
      const type = /\d/.test(m[1]) ? "ol" : "ul";
      if (!list || list.type !== type) { closeList(); const n = parseInt(m[1], 10); out.push(type === "ol" && n !== 1 ? `<ol start="${n}">` : `<${type}>`); list = { type }; }
      const task = m[2].match(/^\[([ xX])\]\s+(.*)$/);
      if (task) {
        const checked = task[1] !== " " ? " checked" : "";
        const attr = top ? `data-line="${i}"` : "disabled";
        out.push(`<li class="task"><label><input type="checkbox" ${attr}${checked}><span>${line1(task[2])}</span></label></li>`);
      } else {
        out.push(`<li>${line1(m[2])}</li>`);
      }
      continue;
    }
    closeList();
    para.push(line.trim());
  }
  flushPara(); closeList();
  return out.join("\n");
}

/**
 * opts.externalImages: put pictures from other sites in directly (for a file someone chose to import).
 * opts.loadLabel: the words on the button for such a picture; gets the site's name, already escaped.
 */
export const renderMarkdown = (src, opts) => render(src, true, opts);
