// Build the message that goes to the provider. Plain, branded, English only.

import { shell, paragraphsHtml } from './format.js';

export const CASE_RE = /\[(HS-\d{4,})\]/;

export function caseFromSubject(subject) {
  const m = CASE_RE.exec(subject || '');
  return m ? m[1] : null;
}

export function subjectWithCase(subject, caseRef) {
  const clean = (subject || '').replace(CASE_RE, '').replace(/\s{2,}/g, ' ').trim();
  return caseRef ? `${clean} [${caseRef}]` : clean;
}

/** A one-to-one message in the branded shell; the text is shown as typed. */
export function html(text, { brand = 'Hindsight Solutions', footer = '', logoUrl } = {}) {
  return shell(paragraphsHtml(text), { brand, logoUrl, footer: { lines: String(footer || '').split('\n') } });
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
    html: html(draft.text, { ...config, logoUrl: config.logoUrl || (config.baseUrl ? `${config.baseUrl}/email/logo.png` : undefined) }),
    headers: draft.caseRef ? { 'X-Hindsight-Case': draft.caseRef } : undefined,
    attachments: draft.attachments && draft.attachments.length ? draft.attachments : undefined,
  };
}
