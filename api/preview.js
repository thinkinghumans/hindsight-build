// GET /api/preview: the group email as a customer will see it, from a signed link
// on the Chat card (valid 7 days). Shows a made-up first name, never a real customer.
import { context } from '@hindsight/mail/http/context';
import { viewCampaign, render, checkPreview } from '@hindsight/mail';

const page = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' } });

export async function GET(request) {
  const ctx = context();
  const q = Object.fromEntries(new URL(request.url).searchParams);
  if (!ctx.master || !checkPreview(ctx.master, q)) return page('<p>This preview link is not valid or has expired.</p>', 403);
  let c;
  try { c = await viewCampaign(ctx, q.c); } catch { return page('<p>No such email.</p>', 404); }
  const msg = render(ctx, c, { key: `email:${'0'.repeat(32)}`, email: 'alex@example.com', firstName: 'Alex' });
  const stale = String(c.version) !== String(q.v) ? '<p style="background:#fff3cd;padding:8px 12px;margin:0">This email was edited after this link was made. Open the latest card for the current version.</p>' : '';
  const head = `<div style="font:13px Arial,sans-serif;background:#eee;padding:10px 14px">Preview. Subject: <b>${msg.subject.replace(/</g, '&lt;')}</b> · From ${msg.from.replace(/</g, '&lt;')} · Shown with the first name Alex</div>`;
  return page(stale + head + msg.html);
}
