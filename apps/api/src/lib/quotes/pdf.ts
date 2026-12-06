/**
 * Quote PDF lifecycle — single place that renders a quote to PDF, stores it in
 * the private store and records pdf_path/hash on the row. Shared by:
 *   - POST /api/quotes-v2/:id/generate-pdf (admin "Genera PDF")
 *   - sendQuote() (lib/quotes/send.ts), which regenerates the PDF before every
 *     send so the customer always receives the current content
 *   - the public sign page (routes/quote-public.ts), which serves pdf_path as
 *     the document the customer reads before signing.
 */

import type { DocumentSupplier } from '@calicchia/shared';
import { sql, jsonb } from '../../db';
import { loadDocumentSupplier } from '../company-profile';
import { loadSetting } from '../settings-store';
import { generateQuotePdf } from '../quote-pdf';
import { renderQuoteHtml, injectSignatureIntoCustomHtml } from '../quote-renderer';
import { privateFileExists, readPrivateFile, signFileUrl } from '../private-files';

export interface StoredQuotePdf {
  pdfPath: string;
  pdfUrl: string;
  pdfHash: string;
}

export class QuotePdfError extends Error {
  constructor(message: string, readonly status: 404 | 500 = 500) {
    super(message);
    this.name = 'QuotePdfError';
  }
}

/** Storage name ("<file>.pdf") from a stored "quotes/<file>.pdf" path. */
export function quotePdfName(pdfPath: unknown): string | null {
  if (typeof pdfPath !== 'string' || !pdfPath) return null;
  const name = pdfPath.split('/').pop() || '';
  return name.toLowerCase().endsWith('.pdf') ? name : null;
}

/** True when the row points at a PDF that actually exists in the private store. */
export function quotePdfAvailable(pdfPath: unknown): boolean {
  const name = quotePdfName(pdfPath);
  return !!name && privateFileExists('quotes', name);
}

/**
 * Fornitore del preventivo: lo snapshot congelato alla firma per i firmati
 * (una copia rigenerata mostra i dati di quel giorno, non il profilo di oggi),
 * il profilo aziendale per gli altri. Un firmato senza snapshot (firmato
 * dall'immagine precedente durante il deploy della 187) riceve ora quello del
 * profilo corrente: il trigger quotes_signed_guard lascia scrivere lo snapshot
 * una volta sola.
 */
export async function quoteSupplier(row: Record<string, unknown>): Promise<Partial<DocumentSupplier>> {
  const quote = row as { id: string; status: string; supplier_snapshot?: unknown };
  const snapshot = quote.supplier_snapshot;
  if (quote.status === 'signed' && snapshot && typeof snapshot === 'object') return snapshot as Partial<DocumentSupplier>;
  const supplier = await loadDocumentSupplier();
  if (quote.status === 'signed') {
    await sql`UPDATE quotes SET supplier_snapshot = ${jsonb(supplier)} WHERE id = ${quote.id} AND supplier_snapshot IS NULL`;
  }
  return supplier;
}

/**
 * Render the quote (custom HTML document or the shared template) and store
 * the PDF: pdf_path/pdf_hash_sha256 before signature, signed_pdf_path/
 * signed_pdf_sha256 after (the signature hash is never overwritten).
 *
 * Firmato: la copia firmata si genera una volta (alla firma) e poi si
 * restituisce quella, perché il suo SHA-256 è quello consegnato al cliente.
 * `regenerate` (azione esplicita "Rigenera e reinvia") ne produce una nuova;
 * ogni copia resta nello storage e il suo hash nel registro della firma.
 */
export async function renderAndStoreQuotePdf(quoteId: string, opts: { regenerate?: boolean } = {}): Promise<StoredQuotePdf> {
  const rows = await sql`
    SELECT q.*, c.contact_name AS customer_name, c.company_name, o.label AS chosen_payment_label
    FROM quotes q
    LEFT JOIN customers c ON c.id = q.customer_id
    LEFT JOIN quote_payment_options o ON o.id = q.chosen_payment_option_id
    WHERE q.id = ${quoteId}
  `;
  if (!rows.length) throw new QuotePdfError('Non trovato', 404);
  const quote = rows[0];

  const existingSigned = quotePdfName(quote.signed_pdf_path);
  if (quote.status === 'signed' && !opts.regenerate && existingSigned && quote.signed_pdf_sha256
      && privateFileExists('quotes', existingSigned)) {
    return { pdfPath: String(quote.signed_pdf_path), pdfUrl: signFileUrl('quotes', existingSigned), pdfHash: String(quote.signed_pdf_sha256) };
  }

  // Custom HTML quotes render the hand-crafted document as-is (signature
  // injected into its data-sign placeholders once signed); everything else
  // goes through the shared Swiss-editorial template.
  let html: string;
  if (quote.custom_html_path) {
    const name = String(quote.custom_html_path).split('/').pop() || '';
    try {
      html = (await readPrivateFile('quotes', name)).toString('utf-8');
    } catch {
      throw new QuotePdfError('Documento HTML non trovato nello storage', 404);
    }
    html = injectSignatureIntoCustomHtml(html, quote);
  } else {
    const [settings, supplier] = await Promise.all([loadSetting('quote.settings'), quoteSupplier(quote)]);
    html = renderQuoteHtml(quote as Parameters<typeof renderQuoteHtml>[0], { ...settings, supplier });
  }

  const signed = quote.status === 'signed';
  const result = await generateQuotePdf(html, `${signed ? 'Preventivo_firmato' : 'Preventivo'}_${quote.title}`);

  // Firmato: la copia firmata va in signed_pdf_path (pdf_path resta il
  // documento letto prima della firma) e pdf_hash_sha256 resta l'hash
  // probatorio del contenuto approvato.
  if (signed) {
    await sql`
      UPDATE quotes SET signed_pdf_path = ${result.pdfPath}, signed_pdf_sha256 = ${result.pdfHash}, updated_at = now()
      WHERE id = ${quoteId}
    `;
    await sql`INSERT INTO signature_audit_log (quote_id, action, metadata)
              VALUES (${quoteId}, 'signed_pdf_generated', ${jsonb({ sha256: result.pdfHash, file: quotePdfName(result.pdfPath), regenerated: Boolean(existingSigned) })})`;
  } else {
    await sql`
      UPDATE quotes SET pdf_path = ${result.pdfPath}, pdf_hash_sha256 = ${result.pdfHash}, updated_at = now()
      WHERE id = ${quoteId} AND status <> 'signed'
    `;
  }

  return result;
}
