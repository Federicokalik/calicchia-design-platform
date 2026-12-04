import { useMemo } from 'react';
import { tokenizeMessage } from '@calicchia/shared/linkify';
import { cn } from '@/lib/utils';

interface MessageTextProps {
  text: string | null | undefined;
  className?: string;
  /** Elemento contenitore (default <p>; <div> se dentro un altro <p>). */
  as?: 'p' | 'div' | 'span';
}

/**
 * Testo di un messaggio (portale, commenti, WhatsApp): a capo rispettati,
 * link, email e telefoni cliccabili. Niente HTML dal contenuto: i link sono
 * <a> costruiti qui (solo http/https, mailto, tel), il resto è testo.
 */
export function MessageText({ text, className, as: Tag = 'p' }: MessageTextProps) {
  const tokens = useMemo(() => tokenizeMessage(text), [text]);
  return (
    <Tag className={cn('whitespace-pre-wrap break-words [overflow-wrap:anywhere]', className)}>
      {tokens.map((t, i) =>
        t.kind === 'text' ? (
          t.text
        ) : (
          <a
            key={i}
            href={t.href}
            {...(t.kind === 'url' ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})}
            className="underline underline-offset-2 decoration-current/40 hover:decoration-current"
            onClick={(e) => e.stopPropagation()}
          >
            {t.text}
          </a>
        ),
      )}
    </Tag>
  );
}
