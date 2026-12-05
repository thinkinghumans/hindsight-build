// Simple formatting for group email, typed in the Chat form, and the branded
// HTML shell every Hindsight email is sent in.
//
//   ## Heading                       a heading
//   **bold**                         bold text
//   [link text](https://...)         a link inside a sentence
//   [Order canisters](https://...)   alone on its line: a button
//   ![FA326 canister](https://...)   alone on its line: a picture
//   - item                           a list (one item per line)
//   a blank line                     a new paragraph
//
// Links and pictures must start with https:// (links may also be mailto:).
// Everything else is shown as typed; nothing the writer types becomes HTML.

export const THEME = {
  sheet: '#0A1513', // header band, as on the website
  paper: '#EEF2EF', // page and footer
  card: '#FFFFFF',
  ink: '#13211E',
  ink2: '#45534F',
  link: '#1C7F6C', // the accent, darkened to read on white
  accent: '#3DBFA6',
  accentInk: '#04130F',
  line: '#D9E0DC',
  font: 'Arial,Helvetica,sans-serif',
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SAFE_URL = /^(https:\/\/[^\s<>"']+|mailto:[^\s<>"']+)$/i;
const SAFE_IMG = /^https:\/\/[^\s<>"']+$/i;
const LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;

const LINE_BUTTON = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/;
const LINE_IMAGE = /^!\[([^\]\n]*)\]\(([^)\s]+)\)$/;
const LINE_HEADING = /^#{1,3}\s+(.+)$/;
const LINE_ITEM = /^[-*•]\s+(.+)$/;

/** Split the text into blocks: heading, para, list, button, image. */
export function parse(text) {
  const blocks = [];
  let para = [];
  let list = null;
  const flush = () => {
    if (para.length) blocks.push({ type: 'para', lines: para });
    if (list) blocks.push({ type: 'list', items: list });
    para = []; list = null;
  };
  for (const raw of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    let m;
    if (!line) { flush(); continue; }
    if ((m = LINE_IMAGE.exec(line))) { flush(); blocks.push({ type: 'image', alt: m[1], url: m[2] }); continue; }
    if ((m = LINE_BUTTON.exec(line))) { flush(); blocks.push({ type: 'button', label: m[1], url: m[2] }); continue; }
    if ((m = LINE_HEADING.exec(line))) { flush(); blocks.push({ type: 'heading', text: m[1] }); continue; }
    if ((m = LINE_ITEM.exec(line))) { if (para.length) { blocks.push({ type: 'para', lines: para }); para = []; } (list ||= []).push(m[1]); continue; }
    if (list) { blocks.push({ type: 'list', items: list }); list = null; }
    para.push(line);
  }
  flush();
  return blocks;
}

/** Problems with the links and pictures, in words for the writer. Empty if fine. */
export function linkProblems(text) {
  const out = [];
  for (const b of parse(text)) {
    if (b.type === 'image' && !SAFE_IMG.test(b.url)) out.push(`The picture "${b.alt || b.url}" needs an address starting with https://`);
    else if (b.type === 'image' && /\.(webp|svg|avif)(\?|#|$)/i.test(b.url)) out.push(`The picture "${b.alt || b.url}" is a ${b.url.match(/\.(webp|svg|avif)/i)[1].toLowerCase()} file, which Outlook does not show; use a .jpg or .png`);
    if (b.type === 'button' && !SAFE_URL.test(b.url)) out.push(`The button "${b.label}" needs an address starting with https://`);
    const inline = [b.text, ...(b.lines || []), ...(b.items || [])].filter(Boolean).join('\n');
    for (const m of inline.matchAll(LINK)) if (!SAFE_URL.test(m[2])) out.push(`The link "${m[1]}" needs an address starting with https://`);
  }
  return out;
}

function inlineHtml(s, t = THEME) {
  // Escape first, then turn the escaped markers into tags.
  let out = esc(s);
  out = out.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (all, label, url) => {
    const u = url.replace(/&amp;/g, '&');
    return SAFE_URL.test(u) ? `<a href="${esc(u)}" style="color:${t.link};text-decoration:underline">${label}</a>` : all;
  });
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  return out;
}

const inlineText = (s) => String(s).replace(LINK, (all, label, url) => `${label} (${url})`).replace(/\*\*([^*\n]+)\*\*/g, '$1');

/** The body as HTML (table-free blocks with inline styles, safe for mail apps). */
export function bodyHtml(text, t = THEME) {
  const p = `margin:0 0 16px;font-size:16px;line-height:1.55;color:${t.ink}`;
  return parse(text).map((b) => {
    switch (b.type) {
      case 'heading': return `<h2 style="margin:8px 0 12px;font-size:21px;line-height:1.3;font-weight:bold;color:${t.ink}">${inlineHtml(b.text, t)}</h2>`;
      case 'list': return `<ul style="margin:0 0 16px;padding:0 0 0 22px">${b.items.map((i) => `<li style="${p};margin:0 0 6px">${inlineHtml(i, t)}</li>`).join('')}</ul>`;
      case 'image': return SAFE_IMG.test(b.url) ? `<p style="margin:0 0 16px"><img src="${esc(b.url)}" alt="${esc(b.alt)}" width="544" style="display:block;width:100%;max-width:544px;height:auto;border:0"></p>` : '';
      case 'button': return SAFE_URL.test(b.url)
        ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 20px"><tr><td bgcolor="${t.accent}" style="border-radius:4px"><a href="${esc(b.url)}" style="display:inline-block;padding:13px 24px;font-family:${t.font};font-size:16px;font-weight:bold;color:${t.accentInk};text-decoration:none;border-radius:4px">${esc(b.label)}</a></td></tr></table>`
        : `<p style="${p}">${esc(b.label)}</p>`;
      default: return `<p style="${p}">${b.lines.map((l) => inlineHtml(l, t)).join('<br>')}</p>`;
    }
  }).join('\n');
}

/** The body as plain text, for the text part of the message. */
export function bodyText(text) {
  return parse(text).map((b) => {
    switch (b.type) {
      case 'heading': return inlineText(b.text).toUpperCase();
      case 'list': return b.items.map((i) => `- ${inlineText(i)}`).join('\n');
      case 'image': return b.alt ? `[${b.alt}]` : '';
      case 'button': return `${b.label}: ${b.url}`;
      default: return b.lines.map(inlineText).join('\n');
    }
  }).filter(Boolean).join('\n\n');
}

/**
 * The branded shell. body: HTML from bodyHtml or paragraphs.
 * footer: { lines: [text], website, reason, unsubscribeUrl }; all optional.
 */
export function shell(body, { brand = 'Hindsight Solutions', logoUrl, preheader = '', footer = {}, t = THEME } = {}) {
  const logo = logoUrl
    ? `<img src="${esc(logoUrl)}" width="260" height="26" alt="${esc(brand)}" style="display:block;width:260px;max-width:100%;height:auto;border:0;color:${'#EEF1EE'};font-family:${t.font};font-size:18px;font-weight:bold">`
    : `<span style="font-family:${t.font};font-size:18px;font-weight:bold;color:#EEF1EE">${esc(brand)}</span>`;
  const f = [];
  for (const l of footer.lines || []) if (l) f.push(esc(l));
  if (footer.website) f.push(`<a href="${esc(footer.website)}" style="color:${t.ink2};text-decoration:underline">${esc(footer.website.replace(/^https:\/\//, ''))}</a>`);
  if (footer.reason || footer.unsubscribeUrl) {
    f.push([footer.reason ? esc(footer.reason) : '', footer.unsubscribeUrl ? `<a href="${esc(footer.unsubscribeUrl)}" style="color:${t.ink2};text-decoration:underline">Unsubscribe</a>` : ''].filter(Boolean).join(' '));
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><title>${esc(brand)}</title></head>
<body style="margin:0;padding:0;background:${t.paper};font-family:${t.font};color:${t.ink}">
${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${t.paper}">${esc(preheader)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${t.paper}" style="background:${t.paper}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px">
<tr><td bgcolor="${t.sheet}" style="background:${t.sheet};padding:22px 28px;border-radius:6px 6px 0 0">${logo}</td></tr>
<tr><td bgcolor="${t.card}" style="background:${t.card};padding:30px 28px 14px;font-family:${t.font}">
${body}
</td></tr>
<tr><td bgcolor="${t.card}" style="background:${t.card};height:6px;line-height:6px;font-size:0;border-radius:0 0 6px 6px">&nbsp;</td></tr>
<tr><td style="padding:18px 28px 0;font-family:${t.font};font-size:12px;line-height:1.6;color:${t.ink2}">${f.join('<br>')}</td></tr>
</table></td></tr></table></body></html>`;
}

/** Plain paragraphs (for one-to-one replies, where nothing is formatted). */
export function paragraphsHtml(text, t = THEME) {
  return String(text || '').split(/\n{2,}/).map((p) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.55;color:${t.ink}">${esc(p).replace(/\n/g, '<br>')}</p>`).join('\n');
}
