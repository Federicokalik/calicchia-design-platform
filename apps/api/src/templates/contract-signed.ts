import { esc } from './_compile';
import { renderBrandedEmail } from './_layout';
import { companyBrand } from '../lib/company-profile';

export interface ContractSignedPaymentLine {
  label: string;
  amount: string;
  due: string;
}

export interface ContractSignedInput {
  contactName?: string | null;
  quoteTitle: string;
  totalLabel: string;
  signedAt: string;
  /** Modalità scelta alla firma e le sue rate (importi e scadenze già formattati). */
  payment?: { option: string; method?: string | null; lines: ContractSignedPaymentLine[] } | null;
  /** Coordinate per il bonifico (snapshot del fornitore alla firma). */
  bank?: { holder?: string | null; iban: string; bic?: string | null } | null;
  /** Nome commerciale del fornitore (snapshot); default il profilo aziendale. */
  brand?: string | null;
  lang?: 'it' | 'en';
}

const ROW = 'padding:8px 0;color:#5C5C58;font-size:12px;text-transform:uppercase;letter-spacing:2px;';

export async function renderContractSignedEmail(input: ContractSignedInput) {
  const lang = input.lang ?? 'it';
  const brand = (input.brand ?? (await companyBrand()).name).trim();
  const suffix = brand ? ` — ${brand}` : '';
  const name = input.contactName?.trim() || '';
  const greeting = lang === 'en' ? `Hi ${name}`.trim() + ',' : `Ciao ${name}`.trim() + ',';

  const copy =
    lang === 'en'
      ? {
          subject: `Quote "${input.quoteTitle}" signed${suffix}`,
          preview: 'Confirmation: we received your signed quote. The signed copy is attached.',
          headline: 'Quote signed',
          intro: `We confirm receipt of your signed quote "${input.quoteTitle}". The signed copy is attached to this email.`,
          quoteLabel: 'Quote',
          totalLabel: 'Total',
          dateLabel: 'Signed on',
          paymentLabel: 'Payment',
          dueLabel: 'Due',
          bankLabel: 'Bank transfer',
          holderLabel: 'Account holder',
          nextSteps: 'You will receive next-step communications from us in the coming days.',
        }
      : {
          subject: `Preventivo "${input.quoteTitle}" firmato${suffix}`,
          preview: 'Conferma: abbiamo ricevuto il preventivo firmato. In allegato la copia firmata.',
          headline: 'Preventivo firmato',
          intro: `Confermiamo la ricezione del preventivo "${input.quoteTitle}" firmato. In allegato trovi la copia firmata.`,
          quoteLabel: 'Preventivo',
          totalLabel: 'Totale',
          dateLabel: 'Data firma',
          paymentLabel: 'Pagamento',
          dueLabel: 'Scadenza',
          bankLabel: 'Bonifico',
          holderLabel: 'Intestatario',
          nextSteps: 'Riceverai le comunicazioni successive nei prossimi giorni.',
        };

  const payment = input.payment && input.payment.lines.length
    ? `
        <mj-divider border-color="#E6E4DC" border-width="1px" padding="20px 0" />
        <mj-text mj-class="eyebrow">${esc(copy.paymentLabel)} · ${esc(input.payment.option)}${input.payment.method ? ` · ${esc(input.payment.method)}` : ''}</mj-text>
        <mj-table>
          ${input.payment.lines.map((l) => `
          <tr style="border-bottom:1px solid #E6E4DC;">
            <td style="padding:8px 0;">${esc(l.label)}<br/><span style="color:#5C5C58;font-size:12px;">${esc(copy.dueLabel)}: ${esc(l.due)}</span></td>
            <td style="padding:8px 0;text-align:right;font-weight:500;">${esc(l.amount)}</td>
          </tr>`).join('')}
        </mj-table>`
    : '';

  const bank = input.bank?.iban
    ? `
        <mj-text mj-class="muted" padding-top="16px">${esc(copy.bankLabel)}</mj-text>
        <mj-text padding-top="4px">${input.bank.holder ? `${esc(copy.holderLabel)}: ${esc(input.bank.holder)}<br/>` : ''}IBAN <b>${esc(input.bank.iban)}</b>${input.bank.bic ? `<br/>BIC ${esc(input.bank.bic)}` : ''}</mj-text>`
    : '';

  const sections = `
    <mj-section padding="0 24px">
      <mj-column mj-class="card">
        <mj-text mj-class="eyebrow">${esc(copy.headline)}</mj-text>
        <mj-text mj-class="display" padding-top="4px">${esc(greeting)}</mj-text>
        <mj-text padding-top="12px">${esc(copy.intro)}</mj-text>
        <mj-divider border-color="#E6E4DC" border-width="1px" padding="20px 0" />
        <mj-table>
          <tr style="border-bottom:1px solid #E6E4DC;">
            <td style="${ROW}">${esc(copy.quoteLabel)}</td>
            <td style="padding:8px 0;text-align:right;font-weight:500;">${esc(input.quoteTitle)}</td>
          </tr>
          <tr style="border-bottom:1px solid #E6E4DC;">
            <td style="${ROW}">${esc(copy.totalLabel)}</td>
            <td style="padding:8px 0;text-align:right;font-weight:500;">${esc(input.totalLabel)}</td>
          </tr>
          <tr>
            <td style="${ROW}">${esc(copy.dateLabel)}</td>
            <td style="padding:8px 0;text-align:right;">${esc(input.signedAt)}</td>
          </tr>
        </mj-table>
        ${payment}
        ${bank}
        <mj-text padding-top="20px">${esc(copy.nextSteps)}</mj-text>
      </mj-column>
    </mj-section>
  `;

  const compiled = await renderBrandedEmail({
    preview: copy.preview,
    title: copy.subject,
    sectionsMjml: sections,
    lang,
    brand,
  });
  return { subject: copy.subject, ...compiled };
}
