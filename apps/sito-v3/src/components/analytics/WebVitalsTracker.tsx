'use client';

/**
 * WebVitalsTracker — Core Web Vitals (LCP, CLS, INP, FCP, TTFB) via the
 * web-vitals library. Reports to our cookieless /api/track endpoint.
 *
 * Same cookieless invariants as InternalAnalytics.tsx.
 *
 * A differenza delle pageview parte anche senza consenso, come misura anonima
 * delle prestazioni: ogni invio dichiara `consent` (letto al momento
 * dell'invio) e l'API deriva session_id/visit_id solo con `consent: true`
 * (analytics-track.ts, hitCarriesIdentity). Senza consenso il web vital resta
 * senza identità e non conta tra visitatori e sessioni (audit A-022).
 */

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { hasConsent } from '@/lib/cookie-consent';

const TRACK_URL = (() => {
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
  return `${base.replace(/\/$/, '')}/api/track`;
})();

type Metric = {
  name: string;     // 'LCP', 'CLS', 'INP', 'FCP', 'TTFB'
  value: number;
  rating: string;   // 'good' | 'needs-improvement' | 'poor'
  id: string;
};

function send(metric: Metric, page: string): void {
  try {
    const body = JSON.stringify({
      type: 'web_vital',
      page,
      event_name: metric.name,
      event_value: metric.value,
      metadata: { rating: metric.rating, id: metric.id },
      consent: hasConsent('analytics'),
    });
    if (navigator.sendBeacon) {
      // text/plain → simple cross-origin POST, no CORS preflight. sendBeacon non
      // puo` omettere credentials per spec; con application/json scattava
      // preflight + ACAC check, e /api/track strippa Access-Control-Allow-
      // Credentials per invariante cookieless (apps/api/src/app.ts:165). L'api
      // accetta text/plain in analytics-track.ts:62.
      const blob = new Blob([body], { type: 'text/plain' });
      navigator.sendBeacon(TRACK_URL, blob);
      return;
    }
    fetch(TRACK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      credentials: 'omit',
      keepalive: true,
    }).catch(() => { /* never throw */ });
  } catch {
    /* never throw */
  }
}

export function WebVitalsTracker() {
  const pathname = usePathname();

  useEffect(() => {
    // Lazy import keeps the bundle slim on initial render.
    let cancelled = false;
    import('web-vitals')
      .then(({ onLCP, onCLS, onINP, onFCP, onTTFB }) => {
        if (cancelled) return;
        const page = pathname || '/';
        onLCP((m) => send(m as Metric, page));
        onCLS((m) => send(m as Metric, page));
        onINP((m) => send(m as Metric, page));
        onFCP((m) => send(m as Metric, page));
        onTTFB((m) => send(m as Metric, page));
      })
      .catch(() => { /* lib failed to load — skip */ });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  return null;
}
