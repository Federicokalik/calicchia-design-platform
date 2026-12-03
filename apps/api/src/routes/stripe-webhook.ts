import { Hono } from 'hono';
import type Stripe from 'stripe';
import { stripe, isStripeConfigured } from '../lib/stripe';
import { sql, sqlv, jsonb } from '../db';
import { recordPaymentSuccess, recordRefund } from '../lib/payment-events';
import { maskPII } from '../lib/webhook-sanitize';
import { captureException } from '../lib/bugsink';
import { logger } from '../lib/logger';
import { syncCustomerFromStripe } from '../lib/stripe-customer-sync';
import { defaultTaxRate } from '../lib/tax/default-rate';

const log = logger.child({ scope: 'stripe-webhook' });

export const stripeWebhook = new Hono();


// Audit J-K-09: error responses must not leak which check failed (signature
// missing vs invalid vs payload malformed) — that information turns the
// endpoint into an oracle for probing. Stripe requires 4xx on rejection so
// it retries with backoff, so we keep the STATUS code accurate (400 for
// any pre-processing rejection, 500 for handler failure) but make the BODY
// uniformly generic. Diagnostics live in `log.warn`/`log.error` +
// `captureException` (Bugsink) — visible to ops, opaque to probers.
const STRIPE_GENERIC_REJECT = { error: 'Invalid request' } as const;
const STRIPE_GENERIC_FAILURE = { error: 'Internal error' } as const;

stripeWebhook.post('/', async (c) => {
  // Letto a ogni richiesta (non all'import): una rotazione del secret o un
  // ambiente impostato dopo il caricamento del modulo valgono subito.
  const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
  if (!isStripeConfigured() || !STRIPE_WEBHOOK_SECRET) {
    log.warn('stripe-webhook hit but STRIPE_WEBHOOK_SECRET / stripe client not configured');
    return c.json(STRIPE_GENERIC_REJECT, 503);
  }

  const body = await c.req.text();
  const signature = c.req.header('stripe-signature');

  if (!signature) {
    log.warn('stripe-webhook missing stripe-signature header');
    return c.json(STRIPE_GENERIC_REJECT, 400);
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    log.error({ err }, 'stripe-webhook signature verification failed');
    captureException(err instanceof Error ? err : new Error(String(err)), {
      source: 'stripe-webhook', stage: 'signature-verification',
    });
    return c.json(STRIPE_GENERIC_REJECT, 400);
  }

  const logRow: Record<string, unknown> = {
    event_id: event.id,
    event_type: event.type,
    payload: sqlv(maskPII(event.data.object) as unknown as Record<string, unknown>),
  };
  const inserted = await sql`
    INSERT INTO stripe_webhook_logs ${sql(logRow)}
    ON CONFLICT (event_id) DO NOTHING
    RETURNING id
  ` as Array<{ id: string }>;

  if (inserted.length === 0) {
    // Row already exists. A DO NOTHING alone would swallow Stripe's retry of a
    // *failed* event (processed=false) as a 200 duplicate → lost forever. Only
    // treat as a real duplicate when the prior attempt actually succeeded;
    // otherwise reclaim the row and reprocess. (New-event concurrency is still
    // guarded by the DO NOTHING above — only the inserter proceeds.)
    const reclaimed = await sql`
      UPDATE stripe_webhook_logs SET error_message = NULL
      WHERE event_id = ${event.id} AND processed = false
      RETURNING id
    ` as Array<{ id: string }>;
    if (reclaimed.length === 0) {
      return c.json({ received: true, duplicate: true });
    }
  }

  try {
    switch (event.type) {
      case 'customer.created':
      case 'customer.updated': {
        // Prima: upsert che sovrascriveva billing_address (perdendo vat_number,
        // fiscal_code, sdi_code, pec) e contact_name a ogni salvataggio fatto
        // dal gestionale. Regole in lib/stripe-customer-sync.ts.
        const customer = event.data.object as Stripe.Customer;
        if (!customer.deleted) {
          const previous = (event.data as { previous_attributes?: Record<string, unknown> }).previous_attributes;
          await syncCustomerFromStripe(event.type, customer, previous);
        }
        break;
      }

      case 'customer.deleted': {
        const customer = event.data.object as Stripe.Customer;
        await sql`UPDATE customers SET status = 'inactive' WHERE stripe_customer_id = ${customer.id}`;
        break;
      }

      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        const subscription = event.data.object as Stripe.Subscription;
        const stripeCustomerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id;

        const [customer] = await sql`SELECT id FROM customers WHERE stripe_customer_id = ${stripeCustomerId}`;
        if (customer) {
          const item = subscription.items.data[0];
          const startDate = new Date(subscription.start_date * 1000).toISOString().split('T')[0];
          const periodStart = new Date(subscription.current_period_start * 1000).toISOString().split('T')[0];
          const periodEnd = new Date(subscription.current_period_end * 1000).toISOString().split('T')[0];
          const canceledAt = subscription.canceled_at ? new Date(subscription.canceled_at * 1000).toISOString() : null;

          // POST /api/subscriptions pre-creates a local 'incomplete' row and puts
          // its id in the checkout metadata. Attach the Stripe id to THAT row
          // instead of inserting a fresh one — otherwise the pre-created row is
          // orphaned and the customer sees a duplicate subscription. Preserve the
          // local name/provider/metadata (service name + approval state).
          const localId = subscription.metadata?.subscription_id;
          let linked = false;
          if (localId) {
            const rows = await sql`
              UPDATE subscriptions SET
                stripe_subscription_id = ${subscription.id},
                customer_id = ${customer.id},
                stripe_price_id = ${item?.price?.id ?? null},
                amount = ${(item?.price?.unit_amount || 0) / 100},
                currency = ${item?.price?.currency?.toUpperCase() || 'EUR'},
                billing_interval = ${item?.price?.recurring?.interval || 'year'},
                status = ${subscription.status},
                start_date = ${startDate},
                current_period_start = ${periodStart},
                current_period_end = ${periodEnd},
                next_billing_date = ${periodEnd},
                canceled_at = ${canceledAt},
                auto_renew = ${!subscription.cancel_at_period_end},
                updated_at = NOW()
              WHERE id = ${localId}
                AND (stripe_subscription_id IS NULL OR stripe_subscription_id = ${subscription.id})
              RETURNING id
            ` as Array<{ id: string }>;
            linked = rows.length > 0;
          }

          if (!linked) {
            await sql`
              INSERT INTO subscriptions ${sql({
                stripe_subscription_id: subscription.id,
                customer_id: customer.id,
                stripe_price_id: item?.price?.id,
                name: (item?.price?.product as Stripe.Product)?.name || 'Abbonamento',
                amount: (item?.price?.unit_amount || 0) / 100,
                currency: item?.price?.currency?.toUpperCase() || 'EUR',
                billing_interval: item?.price?.recurring?.interval || 'year',
                status: subscription.status,
                start_date: startDate,
                current_period_start: periodStart,
                current_period_end: periodEnd,
                next_billing_date: periodEnd,
                canceled_at: canceledAt,
                auto_renew: !subscription.cancel_at_period_end,
              })}
              ON CONFLICT (stripe_subscription_id) DO UPDATE SET
                status = EXCLUDED.status,
                current_period_start = EXCLUDED.current_period_start,
                current_period_end = EXCLUDED.current_period_end,
                next_billing_date = EXCLUDED.next_billing_date,
                canceled_at = EXCLUDED.canceled_at,
                auto_renew = EXCLUDED.auto_renew
            `;
          }
        }
        break;
      }

      case 'customer.subscription.deleted': {
        const subscription = event.data.object as Stripe.Subscription;
        await sql`UPDATE subscriptions SET status = 'canceled', canceled_at = NOW() WHERE stripe_subscription_id = ${subscription.id}`;
        break;
      }

      case 'invoice.created':
      case 'invoice.updated':
      case 'invoice.finalized':
      case 'invoice.paid':
      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        const stripeCustomerId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id ?? null;
        if (event.type === 'invoice.payment_failed') {
          const { notify } = await import('../lib/notify');
          await notify('payment.failed', {
            title: `Pagamento non riuscito: fattura Stripe ${invoice.number ?? invoice.id}`,
            body: `${((invoice.amount_due ?? 0) / 100).toLocaleString('it-IT', { minimumFractionDigits: 2 })} ${(invoice.currency ?? 'eur').toUpperCase()}${invoice.customer_email ? ` · ${invoice.customer_email}` : ''}`,
            url: '/fatturazione',
            dedupeKey: `stripe:${event.id}`,
          });
        }

        const [customer] = await sql`SELECT id FROM customers WHERE stripe_customer_id = ${stripeCustomerId}`;
        if (customer) {
          let subscriptionId = null;
          if (invoice.subscription) {
            const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription.id;
            const [sub] = await sql`SELECT id FROM subscriptions WHERE stripe_subscription_id = ${subId}`;
            subscriptionId = sub?.id;
          }

          const status = invoice.status === 'paid' ? 'paid' : invoice.status === 'open' ? 'open' : invoice.status === 'void' ? 'void' : 'draft';

          await sql`
            INSERT INTO invoices ${sql({
              stripe_invoice_id: invoice.id,
              customer_id: customer.id,
              subscription_id: subscriptionId,
              invoice_number: invoice.number || `INV-${Date.now()}`,
              status,
              subtotal: (invoice.subtotal || 0) / 100,
              // Aliquota effettiva di Stripe se c'è imposta, altrimenti quella del regime.
              tax_rate: invoice.tax && invoice.subtotal
                ? Math.round((invoice.tax / invoice.subtotal) * 10000) / 100
                : await defaultTaxRate(),
              total: (invoice.total || 0) / 100,
              amount_paid: (invoice.amount_paid || 0) / 100,
              amount_due: (invoice.amount_due || 0) / 100,
              currency: invoice.currency?.toUpperCase() || 'EUR',
              issue_date: invoice.created ? new Date(invoice.created * 1000).toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
              due_date: invoice.due_date ? new Date(invoice.due_date * 1000).toISOString().split('T')[0] : null,
              paid_at: invoice.status === 'paid' && invoice.status_transitions?.paid_at ? new Date(invoice.status_transitions.paid_at * 1000).toISOString() : null,
              stripe_hosted_invoice_url: invoice.hosted_invoice_url,
              stripe_invoice_pdf: invoice.invoice_pdf,
            })}
            ON CONFLICT (stripe_invoice_id) DO UPDATE SET
              status = EXCLUDED.status,
              amount_paid = EXCLUDED.amount_paid,
              amount_due = EXCLUDED.amount_due,
              paid_at = EXCLUDED.paid_at
          `;
        }
        break;
      }

      case 'payment_intent.succeeded':
      case 'payment_intent.payment_failed': {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        if (event.type === 'payment_intent.payment_failed') {
          const { notify } = await import('../lib/notify');
          await notify('payment.failed', {
            title: 'Pagamento con carta non riuscito',
            body: `${(paymentIntent.amount / 100).toLocaleString('it-IT', { minimumFractionDigits: 2 })} ${paymentIntent.currency.toUpperCase()}${paymentIntent.last_payment_error?.message ? ` · ${paymentIntent.last_payment_error.message}` : ''}`,
            url: '/fatturazione',
            dedupeKey: `stripe:${event.id}`,
          });
        }

        if (paymentIntent.customer) {
          const stripeCustomerId = typeof paymentIntent.customer === 'string' ? paymentIntent.customer : paymentIntent.customer.id;
          const [customer] = await sql`SELECT id FROM customers WHERE stripe_customer_id = ${stripeCustomerId}`;

          if (customer) {
            const [inv] = await sql`SELECT id FROM invoices WHERE stripe_payment_intent_id = ${paymentIntent.id} LIMIT 1`;
            await sql`
              INSERT INTO payments ${sql({
                stripe_payment_intent_id: paymentIntent.id,
                customer_id: customer.id,
                invoice_id: inv?.id || null,
                amount: paymentIntent.amount / 100,
                currency: paymentIntent.currency.toUpperCase(),
                status: paymentIntent.status,
                payment_method: paymentIntent.payment_method_types?.[0] || 'card',
              })}
              ON CONFLICT (stripe_payment_intent_id) DO UPDATE SET status = EXCLUDED.status
            `;
          }
        }
        break;
      }

      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : null;
        if (paymentIntentId) {
          await sql`
            UPDATE payment_links
            SET payload_json = payload_json || ${jsonb({ payment_intent_id: paymentIntentId })}::jsonb,
                updated_at = NOW()
            WHERE provider = 'stripe' AND provider_order_id = ${session.id}
          `;
        }
        await recordPaymentSuccess({
          provider: 'stripe',
          providerOrderId: session.id,
          amount: Number(session.amount_total ?? 0) / 100,
          currency: session.currency?.toUpperCase() ?? 'EUR',
          payerEmail: session.customer_details?.email ?? null,
          scheduleIdFallback: session.metadata?.payment_schedule_id ?? null,
        });
        break;
      }

      case 'checkout.session.expired': {
        const session = event.data.object as Stripe.Checkout.Session;
        await sql`
          UPDATE payment_links
          SET status = 'expired', updated_at = NOW()
          WHERE provider = 'stripe'
            AND provider_order_id = ${session.id}
            AND status IN ('pending', 'active')
        `;
        break;
      }

      case 'charge.refunded': {
        const charge = event.data.object as Stripe.Charge;
        const paymentIntentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : null;
        const [link] = await sql`
          SELECT id
          FROM payment_links
          WHERE provider = 'stripe'
            AND (
              provider_order_id = ${paymentIntentId}
              OR payload_json->>'payment_intent_id' = ${paymentIntentId}
              OR payload_json->>'charge_id' = ${charge.id}
            )
          ORDER BY created_at DESC
          LIMIT 1
        ` as Array<{ id: string }>;

        const refund = charge.refunds?.data?.[0];
        if (link && refund) {
          await recordRefund({
            paymentLinkId: link.id,
            amount: Number(refund.amount ?? 0) / 100,
            currency: refund.currency?.toUpperCase() ?? charge.currency?.toUpperCase() ?? 'EUR',
            providerRefundId: refund.id,
            reason: refund.reason ?? null,
          });
        }
        break;
      }

      default:
        log.info(`Evento non gestito: ${event.type}`);
    }

    await sql`UPDATE stripe_webhook_logs SET processed = true WHERE event_id = ${event.id}`;
    return c.json({ received: true });

  } catch (error) {
    captureException(error instanceof Error ? error : new Error(String(error)), {
      source: 'stripe-webhook', event_id: event.id, event_type: event.type,
    });
    await sql`
      UPDATE stripe_webhook_logs SET ${sql({
        processed: false,
        error_message: error instanceof Error ? error.message : 'Unknown error',
      })}
      WHERE event_id = ${event.id}
    `;
    return c.json(STRIPE_GENERIC_FAILURE, 500);
  }
});
