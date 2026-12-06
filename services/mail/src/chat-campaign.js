// Group email in Google Chat: the /email command opens a form, the result is a
// card with who would get it, a preview link, a test send and the owner's approval.

import { KINDS } from './audience.js';
import { GROUPS } from './policy.js';
import {
  createCampaign, editCampaign, viewCampaign, previewCampaign, testSend,
  approveCampaign, sendCampaign, discardCampaign, previewUrl,
} from './campaign.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clip = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const btn = (text, fn, id, extra = {}) => ({ text, onClick: { action: { function: fn, parameters: [{ key: 'campaign', value: id }], ...extra } } });
const listText = (v) => (Array.isArray(v) ? v.join(', ') : v || '');

function describeFilters(f = {}) {
  const parts = [];
  if (listText(f.countries)) parts.push(`in ${listText(f.countries)}`);
  if (listText(f.notCountries)) parts.push(`not in ${listText(f.notCountries)}`);
  if (listText(f.machines)) parts.push(`own ${listText(f.machines)}`);
  if (listText(f.tags)) parts.push(`tagged ${listText(f.tags)}`);
  if (f.orderedSince) parts.push(`ordered since ${f.orderedSince}`);
  if (f.notOrderedSince) parts.push(`no order since ${f.notOrderedSince}`);
  return parts.length ? `Customers ${parts.join(', ')}` : 'All customers';
}

/** The form for a new group email, or for editing one. */
export function campaignDialog(c = {}) {
  const f = c.filters || {};
  const text = (name, label, value, hint, extra = {}) => ({ textInput: { name, label, value: value || '', hintText: hint || '', ...extra } });
  const select = (name, label, options, value) => ({
    selectionInput: { name, label, type: 'DROPDOWN', items: Object.entries(options).map(([v, t]) => ({ text: t, value: v, selected: v === value })) },
  });
  return {
    actionResponse: { type: 'DIALOG', dialogAction: { dialog: { body: { sections: [
      { header: 'The email', widgets: [
        select('kind', 'Kind', KINDS, c.kind || 'news'),
        select('group', 'Sent from', Object.fromEntries(Object.keys(GROUPS).map((g) => [g, `${g}@`])), c.group || 'hello'),
        text('subject', 'Subject', c.subject),
        text('text', 'Text', c.text, 'Write {{first_name}} for each person\'s name. ## Heading, **bold**, [link](https://…). A [Button](https://…) or ![picture](https://…) goes on its own line. Open preview to see it.', { type: 'MULTIPLE_LINE' }),
      ] },
      { header: 'Who gets it (leave blank for everyone)', widgets: [
        text('countries', 'Only these countries', listText(f.countries), 'Country codes, for example US, CA'),
        text('notCountries', 'Not these countries', listText(f.notCountries), 'For example HU'),
        text('machines', 'Owners of these machine types', listText(f.machines), 'PostPro3D, SFX, SF50, SF100, PostPro DP, DPX, PostPro SB'),
        text('tags', 'With these Odoo tags', listText(f.tags)),
        text('orderedSince', 'Ordered on or after', f.orderedSince, 'YYYY-MM-DD'),
        text('notOrderedSince', 'No order since', f.notOrderedSince, 'YYYY-MM-DD, for lapsed customers'),
      ] },
      { widgets: [{ buttonList: { buttons: [c.id ? btn('Save changes', 'campaign_save', c.id) : { text: 'Create draft', onClick: { action: { function: 'campaign_create' } } }] } }] },
    ] } } } },
  };
}

function formValues(ev) {
  const fi = (ev.common && ev.common.formInputs) || {};
  const get = (k) => { const v = fi[k] && fi[k].stringInputs && fi[k].stringInputs.value; return v && v.length ? String(v[0]).trim() : ''; };
  const date = (k) => { const v = get(k); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`${k === 'orderedSince' ? 'Ordered on or after' : 'No order since'} must look like 2026-01-31`); return v || null; };
  return {
    kind: get('kind') || 'news',
    group: get('group') || 'hello',
    subject: get('subject'),
    text: get('text'),
    filters: { countries: get('countries'), notCountries: get('notCountries'), machines: get('machines'), tags: get('tags'), orderedSince: date('orderedSince'), notOrderedSince: date('notOrderedSince') },
  };
}

/** The card for one group email. audience: result of previewCampaign (optional). */
export function campaignCard(ctx, c, audience, note) {
  const status = {
    draft: c.tested ? 'Draft. Tested. Waiting for the owner to approve.' : 'Draft. Send yourself a test before it can be approved.',
    approved: `Approved by ${esc(c.approvedBy)} for ${c.recipientCount} people.`,
    sending: 'Sending…',
    sent: `Sent to ${c.recipientCount} people.`,
    discarded: 'Discarded.',
  }[c.status];
  const widgets = [];
  if (note) widgets.push({ textParagraph: { text: `<i>${esc(note)}</i>` } });
  widgets.push({ decoratedText: { topLabel: 'Who', text: esc(describeFilters(c.filters)), wrapText: true } });
  if (audience) {
    const out = Object.entries(audience.excluded || {}).map(([why, n]) => `${n} ${why}`).join('; ');
    widgets.push({ decoratedText: { topLabel: 'Would go to', text: `<b>${audience.recipients.length} people</b> of ${audience.total} who match${out ? `. Left out: ${esc(out)}` : ''}`, wrapText: true } });
    if (audience.sample.length) widgets.push({ decoratedText: { topLabel: 'First names on the list', text: esc(audience.sample.join(', ')), wrapText: true } });
    if (!ctx.contactsConnected) widgets.push({ textParagraph: { text: '<i>The customer list is not connected yet (Odoo), so nobody matches.</i>' } });
  }
  widgets.push({ decoratedText: { topLabel: `From ${c.group}@ · ${KINDS[c.kind] || c.kind}`, text: `<b>${esc(clip(c.subject, 150))}</b><br>${esc(clip(c.text, 600))}`, wrapText: true } });
  widgets.push({ textParagraph: { text: `<b>${status}</b>` } });
  const sections = [{ widgets }];
  if (c.status === 'draft' || c.status === 'approved') {
    const buttons = [
      { text: 'Open preview', onClick: { openLink: { url: previewUrl(ctx, c.id, c.version) } } },
      btn('Send me a test', 'campaign_test', c.id),
      btn('Refresh list', 'campaign_preview', c.id),
    ];
    if (c.status === 'draft') buttons.push(btn('Approve and send', 'campaign_approve', c.id), btn('Edit', 'campaign_edit', c.id, { interaction: 'OPEN_DIALOG' }), btn('Discard', 'campaign_discard', c.id));
    else buttons.push(btn('Send now', 'campaign_send', c.id));
    sections.push({ widgets: [{ buttonList: { buttons } }] });
  }
  return { cardsV2: [{ cardId: `campaign-${c.id}`, card: { header: { title: 'Group email', subtitle: esc(clip(c.subject, 120)) }, sections } }] };
}

const idOf = (ev) => {
  const p = (ev.common && ev.common.parameters) || {};
  if (p.campaign) return p.campaign;
  return (((ev.action && ev.action.parameters) || []).find((x) => x.key === 'campaign') || {}).value;
};

/**
 * Handle a campaign_* click. ctx.contacts: provider; ctx.batchTransport; ctx.postCard(space, message).
 * Returns the JSON reply for Chat.
 */
export async function handleCampaignEvent(ctx, ev, fn) {
  const actor = ev.user && ev.user.email;
  const space = ev.space && ev.space.name;
  const id = idOf(ev);
  const card = async (note, withAudience = true) => {
    const c = await viewCampaign(ctx, id);
    const audience = withAudience && (c.status === 'draft') ? await previewCampaign(ctx, id, ctx.contacts, { actor }) : null;
    return { actionResponse: { type: 'UPDATE_MESSAGE' }, ...campaignCard(ctx, c, audience, note) };
  };
  const closeDialog = (msg) => ({ actionResponse: { type: 'DIALOG', dialogAction: { actionStatus: { statusCode: 'OK', userFacingMessage: msg } } } });
  const dialogError = (msg) => ({ actionResponse: { type: 'DIALOG', dialogAction: { actionStatus: { statusCode: 'INVALID_ARGUMENT', userFacingMessage: msg } } } });

  switch (fn) {
    case 'campaign_create': {
      let v;
      try { v = formValues(ev); } catch (err) { return dialogError(err.message); }
      try {
        const newId = await createCampaign(ctx, { actor, ...v });
        const c = await viewCampaign(ctx, newId);
        const audience = await previewCampaign(ctx, newId, ctx.contacts, { actor });
        await ctx.postCard(space, campaignCard(ctx, c, audience));
        return closeDialog('Draft created. The card is in this space.');
      } catch (err) { return dialogError(String(err.message || err)); }
    }
    case 'campaign_edit':
      return campaignDialog(await viewCampaign(ctx, id));
    case 'campaign_save': {
      try {
        await editCampaign(ctx, id, actor, formValues(ev));
        const c = await viewCampaign(ctx, id);
        const audience = await previewCampaign(ctx, id, ctx.contacts, { actor });
        await ctx.postCard(space, campaignCard(ctx, c, audience, 'Edited. Send yourself a new test before approving.'));
        return closeDialog('Saved. A fresh card is in this space.');
      } catch (err) { return dialogError(String(err.message || err)); }
    }
    default:
      break;
  }

  try {
    switch (fn) {
      case 'campaign_preview':
        return await card('List refreshed.');
      case 'campaign_test':
        await testSend(ctx, id, actor, ctx.transport);
        return await card(`Test sent to ${actor}.`);
      case 'campaign_approve': {
        const n = await approveCampaign(ctx, id, actor, ctx.contacts);
        const r = await sendCampaign(ctx, id, ctx.contacts, ctx.batchTransport);
        return await card(`Approved for ${n} people. Sent ${r.sent}${r.leftOut ? `; ${r.leftOut} left out (unsubscribed since)` : ''}.`, false);
      }
      case 'campaign_send': {
        const r = await sendCampaign(ctx, id, ctx.contacts, ctx.batchTransport);
        return await card(`Sent ${r.sent}.`, false);
      }
      case 'campaign_discard':
        await discardCampaign(ctx, id, actor);
        return await card(null, false);
      default:
        return { text: 'Unknown button.' };
    }
  } catch (err) {
    return card(String(err.message || err)).catch(() => ({ text: String(err.message || err) }));
  }
}
