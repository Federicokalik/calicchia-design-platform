import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';

const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL ??
  process.env.PORTAL_API_URL ??
  'http://localhost:3001'
).replace(/\/$/, '');

/**
 * GET /api/portal/invoices/{id}/pdf
 *
 * PDF di cortesia di una fattura elettronica del cliente (fase 8). Inoltra
 * all'API con il cookie del portale e restituisce il file così com'è.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return NextResponse.json({ error: 'Fattura non trovata' }, { status: 404 });
  }
  const cookieStore = await cookies();
  const cookieHeader = cookieStore.toString();

  const res = await fetch(`${API_BASE}/api/portal/invoices/${encodeURIComponent(id)}/pdf`, {
    headers: cookieHeader ? { Cookie: cookieHeader } : {},
    cache: 'no-store',
  });

  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({ error: 'PDF non disponibile' }));
    return NextResponse.json(data, { status: res.status || 502 });
  }

  return new NextResponse(res.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': res.headers.get('content-disposition') ?? 'attachment',
      'Cache-Control': 'private, no-store',
    },
  });
}
