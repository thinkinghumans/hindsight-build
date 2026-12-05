// /api/unsubscribe?t=…  GET shows a button; POST records the choice in the brain.
// Mail apps that support one-click unsubscribe POST here directly (RFC 8058).
import { context } from '@hindsight/mail/http/context';
import { unsubscribe } from '@hindsight/mail';

const page = (inner, status = 200) => new Response(
  `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hindsight Solutions</title><body style="font:16px Arial,sans-serif;max-width:480px;margin:60px auto;padding:0 16px;color:#1b1b1b"><p><b>Hindsight Solutions</b></p>${inner}</body>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store' } },
);

export async function GET(request) {
  const t = new URL(request.url).searchParams.get('t') || '';
  return page(`<p>Stop getting group emails from Hindsight Solutions? You will still get replies about your own orders and service.</p>
<form method="post"><input type="hidden" name="t" value="${t.replace(/[^\w.-]/g, '')}"><button style="font-size:16px;padding:10px 18px">Unsubscribe</button></form>`);
}

export async function POST(request) {
  const url = new URL(request.url);
  let t = url.searchParams.get('t');
  if (!t) { const form = await request.formData().catch(() => null); t = form && form.get('t'); }
  const ok = await unsubscribe(context(), String(t || '')).catch(() => false);
  return ok ? page('<p>Done. You will not get group emails from us again.</p>') : page('<p>This link is not valid. Reply to any of our emails and we will take you off the list.</p>', 400);
}
