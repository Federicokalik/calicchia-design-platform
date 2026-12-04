import type { CSSProperties } from 'react';
import { tokenizeMessage } from '@calicchia/shared/linkify';

interface MessageTextProps {
  text: string | null | undefined;
  className?: string;
  style?: CSSProperties;
}

/**
 * Testo di un messaggio del portale: a capo rispettati, link, email e
 * telefoni cliccabili. Nessun HTML dal contenuto: gli <a> nascono qui (solo
 * http/https, mailto, tel), il resto è testo escapato da React.
 */
export function MessageText({ text, className, style }: MessageTextProps) {
  const tokens = tokenizeMessage(text);
  return (
    <p className={className} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', ...style }}>
      {tokens.map((t, i) =>
        t.kind === 'text' ? (
          t.text
        ) : (
          <a
            key={i}
            href={t.href}
            {...(t.kind === 'url' ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})}
            className="underline underline-offset-4 transition-opacity hover:opacity-70"
          >
            {t.text}
          </a>
        ),
      )}
    </p>
  );
}
