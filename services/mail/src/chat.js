// Google Chat: one card per draft in the Group's space, with Send, Edit,
// Discard and Assign. Clicks come back here and become brain events.

import { append } from '@hindsight/brain';
import { view, approve, discard, edit, send } from './index.js';
import { handleCampaignEvent } from './chat-campaign.js';

const LABEL = { orders: 'Orders', support: 'Support', accounts: 'Accounts', hello: 'Hello' };
const REASON = { price: 'a price', date: 'a date or promise', credit: 'credit or a refund', type: 'a quote' };

const clip = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const button = (text, fn, draftId, extra = {}) => ({ text, onClick: { action: { function: fn, parameters: [{ key: 'draft', value: draftId }], ...extra } } });

/**
 * Build the card for a draft.
 * d: result of view(); incoming: { from, text } of the customer's message (optional)
 */
export function draftCard(d, { incoming, ownerName = 'the owner' } = {}) {
  const caseRef = d.refs.case || 'No case';
  const group = LABEL[d.refs.group] || d.refs.group;
  const widgets = [];
  if (incoming) {
    widgets.push({ decoratedText: { topLabel: `From ${esc(incoming.from)}`, text: esc(clip(incoming.text, 700)), wrapText: true } });
  }
  widgets.push({ decoratedText: { topLabel: `Draft ${d.type.replace(/_/g, ' ')} to ${esc((d.content && d.content.to || []).join(', '))}`, text: esc(clip(d.content && d.content.text, 1500)), wrapText: true } });

  let status;
  if (d.status === 'sent') status = `Sent${d.approvedBy ? ` (clicked by ${esc(d.approvedBy)})` : ' automatically'}.`;
  else if (d.status === 'discarded') status = 'Discarded.';
  else if (d.gate === 'owner') status = `Needs ${esc(ownerName)}: mentions ${d.reasons.map((r) => REASON[r] || r).join(', ')}.`;
  else if (d.gate === 'auto') status = 'Sends automatically.';
  else status = 'Waiting for someone to click Send.';
  widgets.push({ textParagraph: { text: `<b>${status}</b>` } });

  const open = !['sent', 'discarded'].includes(d.status);
  const sections = [{ widgets }];
  if (open) {
    sections.push({ widgets: [{ buttonList: { buttons: [
      button(d.gate === 'owner' ? 'Approve and send' : 'Send', 'send', d.id),
      button('Edit', 'edit_open', d.id, { interaction: 'OPEN_DIALOG' }),
      button('Discard', 'discard', d.id),
      button('Assign to me', 'assign', d.id),
    ] } }] });
  }
  return {
    cardsV2: [{
      cardId: `draft-${d.id}`,
      card: { header: { title: `${caseRef} · ${group}`, subtitle: esc(clip(d.content && d.content.subject, 120)) }, sections },
    }],
  };
}

function editDialog(d) {
  return {
    actionResponse: { type: 'DIALOG', dialogAction: { dialog: { body: { sections: [{ widgets: [
      { textInput: { name: 'subject', label: 'Subject', value: (d.content && d.content.subject) || '' } },
      { textInput: { name: 'text', label: 'Reply', type: 'MULTIPLE_LINE', value: (d.content && d.content.text) || '' } },
      { buttonList: { buttons: [button('Save', 'edit_save', d.id)] } },
    ] }] } } } },
  };
}

const param = (ev, key) => {
  const p = (ev.common && ev.common.parameters) || {};
  if (p[key]) return p[key];
  const list = (ev.action && ev.action.parameters) || [];
  return (list.find((x) => x.key === key) || {}).value;
};
const input = (ev, name) => {
  const f = ev.common && ev.common.formInputs && ev.common.formInputs[name];
  return f && f.stringInputs && f.stringInputs.value ? f.stringInputs.value[0] : undefined;
};
const fn = (ev) => (ev.common && ev.common.invokedFunction) || (ev.action && ev.action.actionMethodName);

/**
 * Handle one Chat event (after verifyChatRequest). Returns the JSON reply for Chat.
 * ctx.config.owners: the owner's email address(es); ctx.transport: the mail sender.
 */
export async function handleChatEvent(ctx, ev) {
  const actor = ev.user && ev.user.email;
  if (!actor) return { text: 'I could not tell who clicked.' };
  if (ev.type !== 'CARD_CLICKED') return {}; // plain messages are recorded by the chat capture, not here
  if (ev.dialogEventType === 'CANCEL_DIALOG') return { actionResponse: { type: 'DIALOG', dialogAction: { actionStatus: { statusCode: 'OK' } } } };
  const name = fn(ev) || '';
  if (name.startsWith('campaign_')) return handleCampaignEvent(ctx, ev, name);
  const id = param(ev, 'draft');
  if (!id) return { text: 'That button has no draft.' };
  const update = async (note) => ({ actionResponse: { type: 'UPDATE_MESSAGE' }, ...withNote(draftCard(await view(ctx, id), { ownerName: ctx.config.ownerName }), note) });

  try {
    switch (fn(ev)) {
      case 'send':
        await approve(ctx, id, actor);
        await send(ctx, id, ctx.transport);
        return update();
      case 'discard':
        await discard(ctx, id, actor);
        return update();
      case 'assign': {
        const d = await view(ctx, id);
        await append(ctx.db, { source: 'chat', kind: 'mail.assigned', actor, refs: d.refs, body: { to: actor } });
        return update(`Assigned to ${actor}.`);
      }
      case 'edit_open':
        return editDialog(await view(ctx, id));
      case 'edit_save':
        await edit(ctx, id, actor, { subject: input(ev, 'subject'), text: input(ev, 'text') });
        return { actionResponse: { type: 'DIALOG', dialogAction: { actionStatus: { statusCode: 'OK', userFacingMessage: 'Saved. Click Send on the card when ready.' } } } };
      default:
        return { text: 'Unknown button.' };
    }
  } catch (err) {
    return update(String(err.message || err));
  }
}

function withNote(card, note) {
  if (!note) return card;
  card.cardsV2[0].card.sections.unshift({ widgets: [{ textParagraph: { text: `<i>${esc(note)}</i>` } }] });
  return card;
}
