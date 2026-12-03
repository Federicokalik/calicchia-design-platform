import { Logo } from './logo';

interface AuthCoverProps {
  headline: string;
  description: string;
  bullets: string[];
}

/**
 * Pannello sinistro di login e setup — stessa composizione del login del
 * portale clienti (apps/sito-v3 …/clienti/login/page.tsx): superficie card,
 * logo in alto, titolo in Funnel Display, note in etichette maiuscole.
 * Niente foto stock e niente citazioni: la tipografia fa il lavoro visivo.
 */
export function AuthCover({ headline, description, bullets }: AuthCoverProps) {
  return (
    <div className="relative hidden lg:flex flex-col justify-between p-12 xl:p-16 bg-card border-r border-border">
      <div className="flex flex-col items-start gap-1.5">
        <Logo className="h-8 w-auto text-foreground" />
        <span className="text-[11px] font-medium uppercase leading-none tracking-[0.18em] text-muted-foreground">
          Admin
        </span>
      </div>

      <div className="space-y-5 max-w-md">
        <p className="font-display text-[clamp(2rem,1.4vw_+_1.5rem,2.5rem)] font-medium leading-[1.1] tracking-tight text-balance text-foreground">
          {headline}
        </p>
        <p className="text-sm leading-relaxed text-muted-foreground max-w-sm">{description}</p>
      </div>

      <ul className="space-y-2">
        {bullets.map((bullet) => (
          <li
            key={bullet}
            className="text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground"
          >
            {bullet}
          </li>
        ))}
      </ul>
    </div>
  );
}
