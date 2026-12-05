// GET /api/health: is the brain reachable and is its chain whole? No data is returned.
import { verify } from '@hindsight/brain';
import { context } from '@hindsight/mail/http/context';

export async function GET() {
  try {
    const result = await verify(context().db);
    return Response.json({ ok: result.ok, chain: result.ok ? 'whole' : 'broken' }, { status: result.ok ? 200 : 500 });
  } catch {
    return Response.json({ ok: false, chain: 'unreachable' }, { status: 503 });
  }
}
