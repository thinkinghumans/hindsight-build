// Build the message that goes to the provider. Plain, branded, English only.

export const CASE_RE = /\[(HS-\d{4,})\]/;

export function caseFromSubject(subject) {
  const m = CASE_RE.exec(subject || '');
  return m ? m[1] : null;
}

export function subjectWithCase(subject, caseRef) {
  const clean = (subject || '').replace(CASE_RE, '').replace(/\s{2,}/g, ' ').trim();
  return caseRef ? `${clean} [${caseRef}]` : clean;
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function html(text, { brand = 'Hindsight Solutions', footer = '' } = {}) {
  const paras = String(text || '').split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  return `<!doctype html><html><body style="margin:0;background:#f5f5f2;font-family:Arial,Helvetica,sans-serif;color:#1b1b1b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff">
<tr><td style="padding:20px 28px;border-bottom:1px solid #e5e5e0;font-weight:bold;letter-spacing:.02em">${esc(brand)}</td></tr>
<tr><td style="padding:24px 28px;font-size:15px;line-height:1.5">${paras}</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #e5e5e0;font-size:12px;color:#666">${esc(footer)}</td></tr>
</table></td></tr></table></body></html>`;
}

/**
 * config: { domain, brand, footer }
 * draft:  { group, caseRef, to, cc, subject, text, attachments }
 */
export function compose(config, draft) {
  const from = `${config.brand} <${draft.group}@${config.domain}>`;
  return {
    from,
    reply_to: `${draft.group}@${config.domain}`,
    to: draft.to,
    cc: draft.cc && draft.cc.length ? draft.cc : undefined,
    subject: subjectWithCase(draft.subject, draft.caseRef),
    text: `${draft.text}\n\n--\n${config.footer}`,
    html: html(draft.text, config),
    headers: draft.caseRef ? { 'X-Hindsight-Case': draft.caseRef } : undefined,
    attachments: draft.attachments && draft.attachments.length ? draft.attachments : undefined,
  };
}
