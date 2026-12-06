// Dry run of the order flow against live Odoo: prints what it would do, changes nothing.
//   doppler run -p hindsight-build -c prd -- node scripts/orders-sync.mjs [since ISO]
import { context } from '@hindsight/mail/http/context';
import { syncOrders } from '@hindsight/mail/orders';

const ctx = context();
const since = process.argv[2] || ctx.orderFlowFrom;
const { log } = await syncOrders(ctx, ctx.odoo, { since, dryRun: true });
console.log(log.length ? log.join('\n') : 'nothing to do');
await ctx.db.end();
