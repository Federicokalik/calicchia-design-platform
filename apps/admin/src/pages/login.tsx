import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Fingerprint, Loader2 } from 'lucide-react';
import { AuthCover } from '@/components/brand/auth-cover';
import { Logo } from '@/components/brand/logo';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { fetchCurrentUser } from '@/hooks/use-auth';
import { useCaptcha } from '@/hooks/use-captcha';
import { API_BASE } from '@/lib/api';
import { authClient, authErrorMessage, isPasskeyCancelled } from '@/lib/auth-client';
import { PORTAL_URL } from '@/lib/public-urls';

const CAPTCHA_CONFIGURED = Boolean(
  import.meta.env.VITE_CAP_PUBLIC_URL && import.meta.env.VITE_CAP_SITEKEY_ADMIN_LOGIN,
);

const loginSchema = z.object({
  email: z.string().email('Email non valida'),
  password: z.string().min(1, 'Inserisci la password'),
});

type LoginFormData = z.infer<typeof loginSchema>;

/** Solo percorsi interni: niente '//evil.com' o '/\\evil.com' (audit D-009). */
function safeNextPath(next: string | null): string {
  return next && /^\/(?![/\\])/.test(next) ? next : '/';
}

export default function LoginPage() {
  const [checkingSetup, setCheckingSetup] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [step, setStep] = useState<'credentials' | 'second-factor'>('credentials');
  const [code, setCode] = useState('');
  const [useBackupCode, setUseBackupCode] = useState(false);
  const [trustDevice, setTrustDevice] = useState(true);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const next = safeNextPath(searchParams.get('next'));
  const turnstile = useCaptcha('admin_login');
  const autoFillStarted = useRef(false);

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
  } = useForm<LoginFormData>({ resolver: zodResolver(loginSchema) });

  /** Dopo l'accesso: senza passkey registrate, propone di aggiungerne una. */
  const finishLogin = useCallback(async (method: 'passkey' | 'password') => {
    const user = await fetchCurrentUser().catch(() => null);
    toast.success('Accesso effettuato');
    if (method === 'password' && user && !user.passkey_count) {
      toast('Aggiungi una passkey', {
        description: 'La prossima volta entri con Face ID, Touch ID o Vaultwarden, senza password né codice.',
        duration: 15_000,
        action: { label: 'Aggiungi', onClick: () => navigate('/impostazioni?tab=sicurezza') },
      });
    }
    navigate(next, { replace: true });
  }, [navigate, next]);

  // Passkey proposte dal browser nel campo email (conditional UI), dove supportato.
  useEffect(() => {
    if (checkingSetup || autoFillStarted.current) return;
    autoFillStarted.current = true;
    const pkc = window.PublicKeyCredential as (typeof PublicKeyCredential & {
      isConditionalMediationAvailable?: () => Promise<boolean>;
    }) | undefined;
    if (!pkc?.isConditionalMediationAvailable) return;
    void pkc.isConditionalMediationAvailable().then(async (available) => {
      if (!available) return;
      const { data, error } = await authClient.signIn.passkey({ autoFill: true });
      if (data && !error) await finishLogin('passkey');
    }).catch(() => undefined);
  }, [checkingSetup, finishLogin]);

  const signInWithPasskey = async () => {
    setPasskeyLoading(true);
    try {
      const { data, error } = await authClient.signIn.passkey();
      if (error || !data) {
        if (!isPasskeyCancelled(error)) toast.error(authErrorMessage(error, 'Accesso con passkey non riuscito'));
        return;
      }
      await finishLogin('passkey');
    } finally {
      setPasskeyLoading(false);
    }
  };

  const onSubmitCredentials = async (form: LoginFormData) => {
    if (CAPTCHA_CONFIGURED && !turnstile.token) {
      toast.error(turnstile.error ?? 'Verifica anti-bot in corso. Attendi un istante e riprova.');
      return;
    }
    setIsLoading(true);
    try {
      const { data, error } = await authClient.signIn.email({
        email: form.email.trim().toLowerCase(),
        password: form.password,
        fetchOptions: { headers: turnstile.token ? { 'x-captcha-response': turnstile.token } : {} },
      });
      if (error) {
        turnstile.reset();
        toast.error(authErrorMessage(error, 'Accesso non riuscito'));
        return;
      }
      if ((data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
        setStep('second-factor');
        setCode('');
        return;
      }
      await finishLogin('password');
    } finally {
      setIsLoading(false);
    }
  };

  const onSubmitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = code.trim();
    if (!value) {
      toast.error(useBackupCode ? 'Inserisci un codice di recupero' : 'Inserisci il codice dell’app di autenticazione');
      return;
    }
    setIsLoading(true);
    try {
      const { error } = useBackupCode
        ? await authClient.twoFactor.verifyBackupCode({ code: value, trustDevice })
        : await authClient.twoFactor.verifyTotp({ code: value.replace(/\s/g, ''), trustDevice });
      if (error) {
        setCode('');
        toast.error(authErrorMessage(error, 'Codice non valido'));
        return;
      }
      await finishLogin('password');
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
      <AuthCover
        headline="Il tuo lavoro, in un posto solo."
        description="Clienti, progetti, preventivi, fatture e calendario. Tutto qui, sempre aggiornato."
        bullets={['Accesso con passkey: Face ID, Touch ID o Vaultwarden', 'Resti dentro finché usi il pannello almeno ogni 3 mesi']}
      />

      <div className="flex items-center justify-center p-8">
        <div className="w-full max-w-sm space-y-8">
          <div className="lg:hidden flex justify-start">
            <Logo className="h-6 w-auto text-foreground" />
          </div>

          {step === 'credentials' ? (
            <>
              <div className="space-y-2">
                <h1 className="font-display text-[2rem] font-medium leading-[1.1] tracking-tight">Accedi</h1>
                <p className="text-muted-foreground text-sm">Con la passkey salvata su questo dispositivo o nel password manager.</p>
              </div>

              <Button type="button" className="w-full" size="lg" onClick={signInWithPasskey} disabled={passkeyLoading || isLoading}>
                {passkeyLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Fingerprint className="mr-2 h-4 w-4" />}
                Accedi con passkey
              </Button>

              <div className="flex items-center gap-3 text-[11px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                oppure con la password
                <span className="h-px flex-1 bg-border" />
              </div>

              <form onSubmit={handleSubmit(onSubmitCredentials)} className="space-y-5">
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="admin@example.com"
                    // "webauthn": il browser propone le passkey salvate nel campo.
                    autoComplete="username webauthn"
                    {...register('email')}
                  />
                  {errors.email && <p className="text-xs text-destructive">{errors.email.message}</p>}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="password">Password</Label>
                  <Input id="password" type="password" placeholder="••••••••" autoComplete="current-password" {...register('password')} />
                  {errors.password && <p className="text-xs text-destructive">{errors.password.message}</p>}
                </div>

                {/* Turnstile / Cap: widget visibile (appearance: always sul hook). */}
                <div ref={turnstile.containerRef} style={{ minWidth: 300 }} />
                {turnstile.error && <p className="text-xs text-destructive">{turnstile.error}</p>}

                <Button type="submit" variant="outline" className="w-full" disabled={isLoading || passkeyLoading}>
                  {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {isLoading ? 'Accesso in corso…' : 'Accedi con la password'}
                </Button>
              </form>
            </>
          ) : (
            <>
              <div className="space-y-2">
                <h1 className="font-display text-[2rem] font-medium leading-[1.1] tracking-tight">Verifica</h1>
                <p className="text-muted-foreground text-sm">
                  {useBackupCode
                    ? 'Inserisci uno dei codici di recupero. Ogni codice vale una volta sola.'
                    : 'Inserisci il codice a 6 cifre dell’app di autenticazione.'}
                </p>
              </div>

              <form onSubmit={onSubmitCode} className="space-y-5">
                <div className="space-y-2">
                  <Label htmlFor="second-factor-code">{useBackupCode ? 'Codice di recupero' : 'Codice'}</Label>
                  <Input
                    id="second-factor-code"
                    type="text"
                    inputMode={useBackupCode ? 'text' : 'numeric'}
                    autoComplete="one-time-code"
                    placeholder={useBackupCode ? 'abcde-12345' : '123456'}
                    autoFocus
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </div>

                <div className="flex items-start gap-3 rounded-sm border border-border p-3">
                  <Checkbox id="trust-device" checked={trustDevice} onCheckedChange={(v) => setTrustDevice(v === true)} />
                  <div className="space-y-1 leading-none">
                    <Label htmlFor="trust-device" className="text-sm font-medium">Dispositivo fidato</Label>
                    <p className="text-xs text-muted-foreground">Per 30 giorni, su questo dispositivo, la password basta.</p>
                  </div>
                </div>

                <Button type="submit" className="w-full" disabled={isLoading}>
                  {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Verifica
                </Button>

                <div className="flex justify-between text-xs">
                  <button type="button" className="text-muted-foreground underline underline-offset-4 hover:text-foreground" onClick={() => { setUseBackupCode((v) => !v); setCode(''); }}>
                    {useBackupCode ? 'Usa il codice dell’app' : 'Usa un codice di recupero'}
                  </button>
                  <button type="button" className="text-muted-foreground underline underline-offset-4 hover:text-foreground" onClick={() => { setStep('credentials'); setCode(''); turnstile.reset(); }}>
                    Indietro
                  </button>
                </div>
              </form>
            </>
          )}

          <div className="space-y-2 border-t border-border pt-5">
            <p className="text-xs text-muted-foreground">Pannello amministrativo riservato.</p>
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
