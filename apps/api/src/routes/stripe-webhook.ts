import { Hono } from 'hono';
import type Stripe from 'stripe';
import { stripe, isStripeConfigured } from '../lib/stripe';
import { sql, sqlv, jsonb } from '../db';
import { recordPaymentSuccess, recordRefund } from '../lib/payment-events';
import { maskPII } from '../lib/webhook-sanitize';
import { captureException } from '../lib/bugsink';
import { logger } from '../lib/logger';
import { syncCustomerFromStripe } from '../lib/stripe-customer-sync';

const log = logger.child({ scope: 'stripe-webhook' });

/**
 * Abbonamento di una fattura Stripe: dalla mappatura scritta dagli eventi
 * invoice.* (fase 8), poi dallo storico invoices, infine chiedendolo a Stripe
 * (il payment_intent può arrivare prima dell'evento della fattura).
 */
async function subscriptionForStripeInvoice(stripeInvoiceId: string): Promise<{ subscription_id: string | null } | null> {
  const [mapped] = await sql`
    SELECT subscription_id FROM stripe_invoice_subscriptions WHERE stripe_invoice_id = ${stripeInvoiceId}
    UNION ALL
    SELECT subscription_id FROM invoices WHERE stripe_invoice_id = ${stripeInvoiceId}
    LIMIT 1
  ` as Array<{ subscription_id: string | null }>;
  if (mapped) return mapped;
  if (!isStripeConfigured()) return null;
  try {
    const remote = await stripe.invoices.retrieve(stripeInvoiceId);
    const subRef = (remote as unknown as { subscription?: string | { id: string } | null }).subscription;
    if (!subRef) return { subscription_id: null };
    const subId = typeof subRef === 'string' ? subRef : subRef.id;
    const [sub] = await sql`SELECT id FROM subscriptions WHERE stripe_subscription_id = ${subId}` as Array<{ id: string }>;
    return { subscription_id: sub?.id ?? null };
  } catch (err) {
    log.warn({ err, stripeInvoiceId }, 'fattura Stripe non recuperata: incasso senza abbonamento');
    return null;
  }
}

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

        // Fase 8: la tabella invoices è uno storico in sola lettura. Della
        // fattura Stripe serve solo sapere a quale abbonamento appartiene, per
        // collegare l'incasso del payment_intent (registro, fase 3); il
        // documento fiscale è la fattura elettronica.
        if (stripeCustomerId) {
          const [customer] = await sql`SELECT id FROM customers WHERE stripe_customer_id = ${stripeCustomerId}` as Array<{ id: string }>;
          let subscriptionId: string | null = null;
          const subRef = (invoice as unknown as { subscription?: string | { id: string } | null }).subscription;
          if (subRef) {
            const subId = typeof subRef === 'string' ? subRef : subRef.id;
            const [sub] = await sql`SELECT id FROM subscriptions WHERE stripe_subscription_id = ${subId}` as Array<{ id: string }>;
            subscriptionId = sub?.id ?? null;
          }
          await sql`
            INSERT INTO stripe_invoice_subscriptions (stripe_invoice_id, subscription_id, customer_id)
            VALUES (${invoice.id}, ${subscriptionId}, ${customer?.id ?? null})
            ON CONFLICT (stripe_invoice_id) DO UPDATE SET
              subscription_id = COALESCE(EXCLUDED.subscription_id, stripe_invoice_subscriptions.subscription_id),
              customer_id = COALESCE(EXCLUDED.customer_id, stripe_invoice_subscriptions.customer_id)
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

        // Registro degli incassi (fase 3): ogni payment intent riuscito è un
        // incasso, anche i rinnovi degli abbonamenti. La tabella di prima
        // (payments_stripe_legacy) non si scrive più. Il checkout di un link
        // usa la stessa chiave (il payment intent): nessun doppio conteggio.
        if (event.type === 'payment_intent.succeeded') {
          let customerId: string | null = null;
          if (paymentIntent.customer) {
            const stripeCustomerId = typeof paymentIntent.customer === 'string' ? paymentIntent.customer : paymentIntent.customer.id;
            const [customer] = await sql`SELECT id FROM customers WHERE stripe_customer_id = ${stripeCustomerId}` as Array<{ id: string }>;
            customerId = customer?.id ?? null;
          }
          const stripeInvoiceId = (paymentIntent as unknown as { invoice?: string | { id: string } | null }).invoice;
          const invoiceRef = typeof stripeInvoiceId === 'string' ? stripeInvoiceId : stripeInvoiceId?.id ?? null;
          const inv = invoiceRef ? await subscriptionForStripeInvoice(invoiceRef) : null;
          const { recordPayment } = await import('../lib/money/ledger');
          const res = await recordPayment({
            amountCents: paymentIntent.amount_received || paymentIntent.amount,
            receivedOn: new Date(paymentIntent.created * 1000),
            method: 'stripe',
            source: 'stripe',
            provider: 'stripe',
            providerRef: paymentIntent.id,
            customerId,
            subscriptionId: inv?.subscription_id ?? null,
            payerEmail: paymentIntent.receipt_email ?? null,
            description: paymentIntent.description || (inv ? 'Rinnovo abbonamento' : 'Pagamento con carta'),
            metadata: { stripe_invoice_id: invoiceRef },
          });
          if (res.created) {
            const { notify } = await import('../lib/notify');
            await notify(customerId ? 'payment.received' : 'payment.orphan', {
              title: `${customerId ? 'Pagamento ricevuto' : 'Pagamento da abbinare'}: ${(res.payment.amount_cents / 100).toLocaleString('it-IT', { minimumFractionDigits: 2 })} EUR`,
              body: `Stripe${paymentIntent.description ? ` · ${paymentIntent.description}` : ''}`,
              entity: customerId ? { type: 'customer', id: customerId } : null,
              url: '/incassi',
              // Stessa chiave del checkout di un link: una sola notifica.
              dedupeKey: `ledger:${res.payment.id}:received`,
              metadata: { ledger_payment_id: res.payment.id, payment_intent_id: paymentIntent.id },
            });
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
          ledgerRef: paymentIntentId,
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
        } else if (refund && paymentIntentId) {
          // Senza link (es. rinnovo di un abbonamento): il rimborso va comunque nel registro.
          const { refundPayment } = await import('../lib/money/ledger');
          await refundPayment({ provider: 'stripe', providerRef: paymentIntentId }, Number(refund.amount ?? 0), {
            refundRef: refund.id,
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
