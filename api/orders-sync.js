// Scheduled every 15 minutes (vercel.json): order confirmations, shipped notices
// and draft invoices from Odoo. Private: only Vercel's scheduler can call it.
import { handleSchedule } from '@vercel/schedules';
import { syncOrders } from '@hindsight/mail/orders';
import { context } from '@hindsight/mail/http/context';

export const POST = handleSchedule(async () => {
  const ctx = context();
  if (!ctx.odoo) return;
  const { log } = await syncOrders(ctx, ctx.odoo, { since: ctx.orderFlowFrom });
  // Counts only: no names or addresses in the logs.
  console.log(`orders-sync: ${log.length} step(s)`);
});
