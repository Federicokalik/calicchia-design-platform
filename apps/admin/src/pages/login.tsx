import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { AuthCover } from '@/components/brand/auth-cover';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/hooks/use-auth';
import { useCaptcha } from '@/hooks/use-captcha';
import { API_BASE } from '@/lib/api';
import { PORTAL_URL } from '@/lib/public-urls';

const CAPTCHA_CONFIGURED = Boolean(
  import.meta.env.VITE_CAP_PUBLIC_URL && import.meta.env.VITE_CAP_SITEKEY_ADMIN_LOGIN,
);

const loginSchema = z.object({
  email: z.string().email('Email non valida'),
  password: z.string().min(6, 'Password troppo corta'),
});

type LoginFormData = z.infer<typeof loginSchema>;

export default function LoginPage() {
  const [isLoading, setIsLoading] = useState(false);
  const [checkingSetup, setCheckingSetup] = useState(true);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const next = searchParams.get('next');
  const { signIn } = useAuth();
  const turnstile = useCaptcha('admin_login');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [rememberMe, setRememberMe] = useState(false);

  useEffect(() => {
    fetch(`${API_BASE}/api/auth/setup-status`, { credentials: 'include' })
      .then((r) => r.json())
      .then((data) => {
        if (data.needs_setup) navigate('/setup', { replace: true });
        else setCheckingSetup(false);
      })
      .catch(() => setCheckingSetup(false));
  }, [navigate]);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
  });

  const onSubmit = async (data: LoginFormData) => {
    if (CAPTCHA_CONFIGURED && !turnstile.token) {
      toast.error(turnstile.error ?? 'Verifica anti-bot in corso. Attendi un istante e riprova.');
      return;
    }
    if (mfaRequired && !mfaCode.trim()) {
      toast.error('Inserisci il codice di autenticazione');
      return;
    }
    setIsLoading(true);
    try {
      const result = await signIn(
        data.email,
        data.password,
        turnstile.token,
        mfaRequired ? mfaCode.trim() : undefined,
        mfaRequired ? rememberMe : false,
      );
      if (result.mfaRequired) {
        // SEC-06 step 2: ask for the TOTP/backup code. The Turnstile token was
        // consumed by step 1 — reset to get a fresh one for the resubmit.
        setMfaRequired(true);
        turnstile.reset();
        toast.info("Inserisci il codice dell'app di autenticazione");
        setIsLoading(false);
        return;
      }
      toast.success('Login effettuato');
      // Audit D-009: harden against protocol-relative URLs ('//evil.com',
      // '/\\evil.com') which startsWith('/') alone would let through. Only
      // accept paths that start with a single '/' followed by anything other
      // than another '/' or a backslash.
      const safeNext = next && /^\/(?![/\\])/.test(next) ? next : '/';
      navigate(safeNext);
    } catch (error) {
      turnstile.reset();
      if (mfaRequired) setMfaCode('');
      toast.error(error instanceof Error ? error.message : 'Errore durante il login');
    } finally {
      setIsLoading(false);
    }
  };

  if (checkingSetup) {
    return (
      <div className="flex h-screen items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2 bg-background">
      {/* Left — cover tipografica, come il login del portale clienti */}
      <AuthCover
        headline="Il tuo lavoro, in un posto solo."
        description="Clienti, progetti, preventivi, fatture e calendario. Tutto qui, sempre aggiornato."
        bullets={['Accesso riservato all’amministratore', 'Sessione con cookie HttpOnly']}
      />

      {/* Right — form */}
      <div className="flex items-center justify-center p-8">
        <div className="w-full max-w-sm space-y-8">
          {/* Mobile logo */}
          <div className="lg:hidden flex justify-start">
            <Logo className="h-6 w-auto text-foreground" />
          </div>

          {/* Title */}
          <div className="space-y-2">
            <h1 className="font-display text-[2rem] font-medium leading-[1.1] tracking-tight">Accedi</h1>
            <p className="text-muted-foreground text-sm">
              Inserisci email e password del pannello.
            </p>
          </div>

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                placeholder="admin@example.com"
                autoComplete="email"
                {...register('email')}
              />
              {errors.email && (
                <p className="text-xs text-destructive">{errors.email.message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                type="password"
                placeholder="••••••••"
                autoComplete="current-password"
                {...register('password')}
              />
              {errors.password && (
                <p className="text-xs text-destructive">{errors.password.message}</p>
              )}
            </div>

            {mfaRequired && (
              <div className="space-y-2">
                <Label htmlFor="mfa-code">Codice di autenticazione</Label>
                <Input
                  id="mfa-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="123456"
                  autoFocus
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Codice a 6 cifre dell'app di autenticazione, oppure un codice di recupero.
                </p>
              </div>
            )}

            {mfaRequired && (
              <div className="flex items-start gap-3 rounded-sm border border-border p-3">
                <Checkbox
                  id="remember-me"
                  checked={rememberMe}
                  onCheckedChange={(checked) => setRememberMe(checked === true)}
                />
                <div className="space-y-1 leading-none">
                  <Label htmlFor="remember-me" className="text-sm font-medium">
                    Ricordami su questo dispositivo
                  </Label>
                  <p className="text-xs text-muted-foreground">Mantiene l'accesso dopo la verifica 2FA.</p>
                </div>
              </div>
            )}

            {/* Cloudflare Turnstile — visible widget (appearance: always sul hook). */}
            <div ref={turnstile.containerRef} style={{ minWidth: 300 }} />
            {turnstile.error && (
              <p className="text-xs text-destructive">{turnstile.error}</p>
            )}

            <Button type="submit" className="w-full" disabled={isLoading}>
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {isLoading ? 'Accesso in corso...' : mfaRequired ? 'Verifica codice' : 'Accedi'}
            </Button>
          </form>

          <div className="space-y-2 border-t border-border pt-5">
            <p className="text-xs text-muted-foreground">
              Pannello amministrativo riservato.
            </p>
            <a
              href={`${PORTAL_URL}/clienti/login`}
              className="inline-block text-[11px] font-medium uppercase tracking-[0.18em] text-foreground underline decoration-border-strong underline-offset-4 transition-colors hover:decoration-primary"
            >
              Area clienti &rarr;
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
