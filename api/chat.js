// POST /api/chat: the Google Chat app's HTTP endpoint.
// Every request must carry a token signed by Google Chat for our project number.
import { append } from '@hindsight/brain';
import { verifyChatRequest } from '@hindsight/mail/google';
import { handleChatEvent } from '@hindsight/mail/chat';
import { campaignDialog } from '@hindsight/mail/chat-campaign';
import { context } from '@hindsight/mail/http/context';

export async function POST(request) {
  const ctx = context();
  try {
    await verifyChatRequest(request.headers.get('authorization'), { audience: ctx.chatAudience });
  } catch {
    return new Response('Unauthorized', { status: 401 });
  }
  const ev = await request.json().catch(() => null);
  if (!ev) return new Response('Bad request', { status: 400 });

  const space = ev.space && ev.space.name;
  const actor = ev.user && ev.user.email;
  if (ev.type === 'ADDED_TO_SPACE' || ev.type === 'REMOVED_FROM_SPACE') {
    await append(ctx.db, { source: 'chat', kind: ev.type === 'ADDED_TO_SPACE' ? 'chat.app_added' : 'chat.app_removed', actor, refs: { space }, body: { space_name: ev.space && ev.space.displayName } });
    if (ev.type === 'REMOVED_FROM_SPACE') return Response.json({});
    return Response.json({ text: `Hindsight is here. Draft replies for this space will appear as cards. Space id: ${space}` });
  }
  const slash = ev.message && ev.message.slashCommand;
  if (ev.type === 'MESSAGE' && slash && String(slash.commandId) === '1') {
    return Response.json(campaignDialog());
  }
  if (ev.type === 'MESSAGE') {
    return Response.json({ text: 'I post draft replies as cards with Send, Edit, Discard and Assign. Type /email to start a group email to customers.' });
  }
  return Response.json(await handleChatEvent(ctx, ev));
}
