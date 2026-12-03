import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Copy, Fingerprint, KeyRound, Laptop, Loader2, LogOut, Pencil, ShieldAlert, ShieldCheck, Smartphone, Trash2,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoadingState } from '@/components/shared/loading-state';
import { fetchCurrentUser } from '@/hooks/use-auth';
import { apiFetch } from '@/lib/api';
import {
  authClient,
  authErrorMessage,
  isPasskeyCancelled,
  isSessionNotFresh,
  suggestedPasskeyName,
  type AuthClientError,
} from '@/lib/auth-client';

interface PasskeyRow {
  id: string;
  name?: string | null;
  createdAt?: string | Date | null;
  deviceType?: string;
  backedUp?: boolean;
}

interface SessionRow {
  id: string;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
  current: boolean;
}

type AuthResult<T> = { data: T | null; error: AuthClientError | null };

const KEYS = {
  me: ['auth-me'],
  passkeys: ['auth-passkeys'],
  sessions: ['auth-sessions'],
};

const dateFmt = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const formatDate = (v: string | Date | null | undefined) => (v ? dateFmt.format(new Date(v)) : '—');

/** Dispositivo e browser leggibili da uno user agent. */
function describeUserAgent(ua: string | null): { label: string; mobile: boolean } {
  if (!ua) return { label: 'Dispositivo sconosciuto', mobile: false };
  const mobile = /iPhone|Android|Mobile/.test(ua);
  const device = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Dispositivo';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : /node|undici|curl/i.test(ua) ? 'Script' : '';
  return { label: browser ? `${device} · ${browser}` : device, mobile };
}

function downloadCodes(codes: string[]) {
  const text = `Codici di recupero — Calicchia Design Admin\nGenerati il ${dateFmt.format(new Date())}\nOgni codice vale una volta sola.\n\n${codes.join('\n')}\n`;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'codici-recupero-admin.txt';
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Impostazioni → Sicurezza (fase 2): passkey, dispositivi collegati, password
 * e codice dell'app. Le operazioni che Better Auth considera sensibili
 * (aggiungere una passkey, cambiare la password) chiedono un accesso degli
 * ultimi 15 minuti: in quel caso compare la conferma con passkey o password.
 */
export function SecuritySection() {
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: KEYS.me, queryFn: fetchCurrentUser });
  const passkeys = useQuery({
    queryKey: KEYS.passkeys,
    queryFn: async () => {
      const { data, error } = (await authClient.passkey.listUserPasskeys()) as AuthResult<PasskeyRow[]>;
      if (error) throw new Error(authErrorMessage(error, 'Passkey non caricate'));
      return data ?? [];
    },
  });
  const sessions = useQuery({
    queryKey: KEYS.sessions,
    queryFn: () => apiFetch('/api/auth/sessions') as Promise<{ sessions: SessionRow[] }>,
  });

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: KEYS.me });
    void queryClient.invalidateQueries({ queryKey: KEYS.passkeys });
    void queryClient.invalidateQueries({ queryKey: KEYS.sessions });
  };

  // ─── Conferma d'identità (sessione fresca) ───────────────────────────────
  const [reauth, setReauth] = useState<{ resolve: (ok: boolean) => void } | null>(null);
  const requestReauth = () => new Promise<boolean>((resolve) => setReauth({ resolve }));

  /** Esegue un'azione; se Better Auth chiede una sessione fresca, conferma l'identità e riprova una volta. */
  async function withFreshSession<T>(action: () => Promise<AuthResult<T>>): Promise<AuthResult<T>> {
    const first = await action();
    if (!isSessionNotFresh(first.error)) return first;
    const previous = sessions.data?.sessions.find((s) => s.current)?.id;
    if (!(await requestReauth())) return { data: null, error: { code: 'REAUTH_CANCELLED', message: 'Conferma annullata' } };
    // La conferma apre una sessione nuova su questo dispositivo: la vecchia non serve più.
    if (previous) await apiFetch(`/api/auth/sessions/${previous}`, { method: 'DELETE' }).catch(() => undefined);
    return action();
  }

  // ─── Passkey ───────────────────────────────
  const [adding, setAdding] = useState(false);
  const addPasskey = async () => {
    setAdding(true);
    try {
      const { error } = await withFreshSession(() => authClient.passkey.addPasskey({ name: suggestedPasskeyName() }) as Promise<AuthResult<unknown>>);
      if (error) {
        if (error.code !== 'REAUTH_CANCELLED' && !isPasskeyCancelled(error)) toast.error(authErrorMessage(error, 'Passkey non aggiunta'));
        return;
      }
      toast.success('Passkey aggiunta: al prossimo accesso basta quella.');
      refreshAll();
    } finally {
      setAdding(false);
    }
  };

  const [renaming, setRenaming] = useState<PasskeyRow | null>(null);
  const [newName, setNewName] = useState('');
  const renamePasskey = useMutation({
    mutationFn: async () => {
      const { error } = (await authClient.passkey.updatePasskey({ id: renaming!.id, name: newName.trim() })) as AuthResult<unknown>;
      if (error) throw new Error(authErrorMessage(error, 'Nome non salvato'));
    },
    onSuccess: () => { setRenaming(null); refreshAll(); },
    onError: (err: Error) => toast.error(err.message),
  });

  const [deleting, setDeleting] = useState<PasskeyRow | null>(null);
  const deletePasskey = useMutation({
    mutationFn: async () => {
      const { error } = (await authClient.passkey.deletePasskey({ id: deleting!.id })) as AuthResult<unknown>;
      if (error) throw new Error(authErrorMessage(error, 'Passkey non eliminata'));
    },
    onSuccess: () => { setDeleting(null); toast.success('Passkey eliminata'); refreshAll(); },
    onError: (err: Error) => toast.error(err.message),
  });

  // ─── Sessioni ───────────────────────────────
  const revokeSession = useMutation({
    mutationFn: (s: SessionRow) => apiFetch(`/api/auth/sessions/${s.id}`, { method: 'DELETE' }) as Promise<{ current: boolean }>,
    onSuccess: (res) => {
      if (res.current) { window.location.assign('/login'); return; }
      toast.success('Dispositivo scollegato');
      refreshAll();
    },
    onError: (err: Error) => toast.error(err.message),
  });
  const revokeOthers = useMutation({
    mutationFn: () => apiFetch('/api/auth/sessions/revoke-others', { method: 'POST' }) as Promise<{ revoked: number }>,
    onSuccess: (res) => { toast.success(res.revoked ? `Scollegati ${res.revoked} dispositivi` : 'Nessun altro dispositivo collegato'); refreshAll(); },
    onError: (err: Error) => toast.error(err.message),
  });

  // ─── Password ───────────────────────────────
  const [pwOpen, setPwOpen] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [pwSaving, setPwSaving] = useState(false);
  const changePassword = async () => {
    if (pw.next.length < 12) return toast.error('La nuova password deve avere almeno 12 caratteri');
    if (pw.next !== pw.confirm) return toast.error('Le password non corrispondono');
    setPwSaving(true);
    try {
      const { error } = await withFreshSession(() => authClient.changePassword({
        currentPassword: pw.current,
        newPassword: pw.next,
        revokeOtherSessions: false,
      }) as Promise<AuthResult<unknown>>);
      if (error) {
        if (error.code !== 'REAUTH_CANCELLED') toast.error(authErrorMessage(error, 'Password non cambiata'));
        return;
      }
      toast.success('Password cambiata');
      setPwOpen(false);
      setPw({ current: '', next: '', confirm: '' });
    } finally {
      setPwSaving(false);
    }
  };

  // ─── Codice dell'app (TOTP) e codici di recupero ───────────────────────────
  const [totpDialog, setTotpDialog] = useState<null | 'enable' | 'disable' | 'codes'>(null);
  const [totpPassword, setTotpPassword] = useState('');
  const [totpSetup, setTotpSetup] = useState<{ uri: string; secret: string; qr: string | null } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [totpBusy, setTotpBusy] = useState(false);

  const closeTotp = () => {
    setTotpDialog(null);
    setTotpPassword('');
    setTotpSetup(null);
    setTotpCode('');
  };

  const startTotp = async () => {
    setTotpBusy(true);
    try {
      if (totpDialog === 'enable') {
        const { data, error } = (await authClient.twoFactor.enable({ password: totpPassword })) as AuthResult<{ totpURI: string; backupCodes: string[] }>;
        if (error || !data) return toast.error(authErrorMessage(error, 'Attivazione non avviata'));
        const secret = new URL(data.totpURI).searchParams.get('secret') ?? '';
        const qr = await QRCode.toDataURL(data.totpURI, { margin: 2, width: 192 }).catch(() => null);
        setTotpSetup({ uri: data.totpURI, secret, qr });
        setBackupCodes(data.backupCodes);
      } else if (totpDialog === 'disable') {
        const { error } = (await authClient.twoFactor.disable({ password: totpPassword })) as AuthResult<unknown>;
        if (error) return toast.error(authErrorMessage(error, 'Codice dell’app non disattivato'));
        toast.success('Codice dell’app disattivato');
        closeTotp();
        refreshAll();
      } else if (totpDialog === 'codes') {
        const { data, error } = (await authClient.twoFactor.generateBackupCodes({ password: totpPassword })) as AuthResult<{ backupCodes: string[] }>;
        if (error || !data) return toast.error(authErrorMessage(error, 'Codici non generati'));
        setBackupCodes(data.backupCodes);
        closeTotp();
      }
    } finally {
      setTotpBusy(false);
    }
  };

  const confirmTotp = async () => {
    setTotpBusy(true);
    try {
      const { error } = (await authClient.twoFactor.verifyTotp({ code: totpCode.replace(/\s/g, '') })) as AuthResult<unknown>;
      if (error) return toast.error(authErrorMessage(error, 'Codice non valido'));
      toast.success('Codice dell’app attivo. Salva i codici di recupero.');
      closeTotp();
      refreshAll();
    } finally {
      setTotpBusy(false);
    }
  };

  if (me.isLoading || passkeys.isLoading) return <LoadingState />;
  const user = me.data;
  const keys = passkeys.data ?? [];
  const sessionRows = sessions.data?.sessions ?? [];
  const mfaEnabled = user?.mfa_enabled === true;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-lg font-medium">Sicurezza</h2>
        <p className="text-sm text-muted-foreground">
          Accedi con una passkey: Face ID, Touch ID, Windows Hello o Vaultwarden su PC e telefono.
          La sessione dura 90 giorni e si rinnova ogni volta che usi il pannello.
        </p>
      </div>

      {/* Passkey */}
      <section className="rounded-md border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
          <div className="flex items-center gap-2">
            <Fingerprint className="h-4 w-4" />
            <h3 className="text-sm font-medium">Passkey</h3>
            {keys.length === 0 && <Badge variant="warning">Nessuna</Badge>}
          </div>
          <Button size="sm" onClick={addPasskey} disabled={adding}>
            {adding ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" />}
            Aggiungi passkey
          </Button>
        </header>
        {keys.length === 0 ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">
            Aggiungine una da ogni dispositivo che usi, oppure salvala in Vaultwarden: si sincronizza fra PC e telefono.
          </p>
        ) : (
          <ul className="divide-y">
            {keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{k.name || 'Passkey senza nome'}</p>
                  <p className="text-xs text-muted-foreground">
                    Aggiunta il {formatDate(k.createdAt)}
                    {k.backedUp ? ' · sincronizzata' : k.deviceType === 'singleDevice' ? ' · solo su questo dispositivo' : ''}
                  </p>
                </div>
                <div className="flex gap-1">
                  <Button size="icon" variant="ghost" aria-label="Rinomina" onClick={() => { setRenaming(k); setNewName(k.name ?? ''); }}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label="Elimina" onClick={() => setDeleting(k)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Dispositivi collegati */}
      <section className="rounded-md border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
          <div className="flex items-center gap-2">
            <Laptop className="h-4 w-4" />
            <h3 className="text-sm font-medium">Dispositivi collegati</h3>
          </div>
          <Button size="sm" variant="outline" onClick={() => revokeOthers.mutate()} disabled={revokeOthers.isPending || sessionRows.length < 2}>
            <LogOut className="mr-2 h-4 w-4" />
            Esci dagli altri dispositivi
          </Button>
        </header>
        {sessions.isLoading ? <LoadingState /> : (
          <ul className="divide-y">
            {sessionRows.map((s) => {
              const ua = describeUserAgent(s.user_agent);
              const Icon = ua.mobile ? Smartphone : Laptop;
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-sm font-medium">
                        {ua.label}
                        {s.current && <Badge variant="success">Questo dispositivo</Badge>}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Ultimo rinnovo {formatDate(s.updated_at)}{s.ip_address ? ` · ${s.ip_address}` : ''} · scade il {formatDate(s.expires_at)}
                      </p>
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => revokeSession.mutate(s)} disabled={revokeSession.isPending}>
                    {s.current ? 'Esci' : 'Scollega'}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Password e codice dell'app */}
      <section className="rounded-md border bg-card">
        <header className="flex items-center gap-2 border-b px-4 py-3">
          {mfaEnabled ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
          <h3 className="text-sm font-medium">Password e codice dell’app</h3>
          {mfaEnabled ? <Badge variant="success">Codice attivo</Badge> : <Badge variant="neutral">Solo password</Badge>}
        </header>
        <div className="space-y-3 px-4 py-4 text-sm">
          <p className="text-muted-foreground">
            L’accesso con la password resta come alternativa alla passkey. Con il codice dell’app attivo chiede anche il
            codice a 6 cifre (o un codice di recupero).
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setPwOpen(true)}>Cambia password</Button>
            {mfaEnabled ? (
              <>
                <Button size="sm" variant="outline" onClick={() => setTotpDialog('codes')}>Nuovi codici di recupero</Button>
                <Button size="sm" variant="ghost" onClick={() => setTotpDialog('disable')}>Disattiva codice dell’app</Button>
              </>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setTotpDialog('enable')}>Attiva codice dell’app</Button>
            )}
          </div>
        </div>
      </section>

      {/* Rinomina passkey */}
      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rinomina passkey</DialogTitle>
            <DialogDescription>Un nome che ti faccia capire dove è salvata (es. “Vaultwarden”, “iPhone”).</DialogDescription>
          </DialogHeader>
          <Input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={80} autoFocus />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRenaming(null)}>Annulla</Button>
            <Button onClick={() => renamePasskey.mutate()} disabled={!newName.trim() || renamePasskey.isPending}>Salva</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Elimina passkey */}
      <Dialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Eliminare la passkey?</DialogTitle>
            <DialogDescription>
              {keys.length === 1
                ? 'È l’unica passkey: dopo potrai accedere solo con la password.'
                : `“${deleting?.name || 'Passkey'}” non servirà più per accedere.`}
              {' '}Eliminala anche dal password manager o dal dispositivo.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>Annulla</Button>
            <Button variant="destructive" onClick={() => deletePasskey.mutate()} disabled={deletePasskey.isPending}>Elimina</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cambia password */}
      <Dialog open={pwOpen} onOpenChange={(o) => { if (!o) { setPwOpen(false); setPw({ current: '', next: '', confirm: '' }); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cambia password</DialogTitle>
            <DialogDescription>Almeno 12 caratteri. Le altre sessioni restano aperte.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="pw-current">Password attuale</Label>
              <Input id="pw-current" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pw-next">Nuova password</Label>
              <Input id="pw-next" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pw-confirm">Ripeti la nuova password</Label>
              <Input id="pw-confirm" type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPwOpen(false)}>Annulla</Button>
            <Button onClick={changePassword} disabled={pwSaving || !pw.current || !pw.next}>
              {pwSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Cambia password
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Codice dell'app: attiva, disattiva, nuovi codici */}
      <Dialog open={!!totpDialog} onOpenChange={(o) => !o && closeTotp()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {totpDialog === 'enable' ? 'Attiva il codice dell’app' : totpDialog === 'disable' ? 'Disattiva il codice dell’app' : 'Nuovi codici di recupero'}
            </DialogTitle>
            <DialogDescription>
              {totpSetup
                ? 'Inquadra il QR con l’app di autenticazione (o con Vaultwarden) e inserisci il codice che mostra.'
                : 'Conferma con la password.'}
            </DialogDescription>
          </DialogHeader>
          {!totpSetup ? (
            <div className="space-y-1.5">
              <Label htmlFor="totp-password">Password</Label>
              <Input id="totp-password" type="password" autoComplete="current-password" value={totpPassword} onChange={(e) => setTotpPassword(e.target.value)} autoFocus />
            </div>
          ) : (
            <div className="space-y-3">
              {totpSetup.qr && <img src={totpSetup.qr} alt="QR del codice dell’app" className="mx-auto h-48 w-48 rounded-sm border bg-white p-1" />}
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded-sm bg-muted px-2 py-1 text-xs">{totpSetup.secret}</code>
                <Button size="icon" variant="ghost" aria-label="Copia" onClick={() => { void navigator.clipboard.writeText(totpSetup.secret); toast.success('Copiato'); }}>
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="totp-code">Codice a 6 cifre</Label>
                <Input id="totp-code" inputMode="numeric" autoComplete="one-time-code" value={totpCode} onChange={(e) => setTotpCode(e.target.value)} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={closeTotp}>Annulla</Button>
            {!totpSetup ? (
              <Button onClick={startTotp} disabled={totpBusy || !totpPassword} variant={totpDialog === 'disable' ? 'destructive' : 'default'}>
                {totpBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Continua
              </Button>
            ) : (
              <Button onClick={confirmTotp} disabled={totpBusy || totpCode.trim().length < 6}>
                {totpBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Attiva
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Codici di recupero appena generati */}
      <Dialog open={!!backupCodes && !totpSetup} onOpenChange={(o) => !o && setBackupCodes(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Codici di recupero</DialogTitle>
            <DialogDescription>
              Salvali in Vaultwarden: li vedi solo adesso. Ognuno vale una volta, al posto del codice dell’app. I codici precedenti non valgono più.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-2 rounded-sm border bg-muted/40 p-3 font-mono text-sm">
            {backupCodes?.map((c) => <span key={c}>{c}</span>)}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { void navigator.clipboard.writeText(backupCodes?.join('\n') ?? ''); toast.success('Codici copiati'); }}>
              <Copy className="mr-2 h-4 w-4" /> Copia
            </Button>
            <Button variant="outline" onClick={() => backupCodes && downloadCodes(backupCodes)}>Scarica .txt</Button>
            <Button onClick={() => setBackupCodes(null)}>Fatto</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ReauthDialog
        open={!!reauth}
        hasPasskeys={keys.length > 0}
        email={user?.email ?? ''}
        onDone={(ok) => { reauth?.resolve(ok); setReauth(null); }}
      />
    </div>
  );
}

/** Conferma d'identità per le operazioni sensibili: passkey se ce n'è una, altrimenti password (+ codice). */
function ReauthDialog({ open, hasPasskeys, email, onDone }: { open: boolean; hasPasskeys: boolean; email: string; onDone: (ok: boolean) => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) { setPassword(''); setCode(''); setNeedsCode(false); setBusy(false); }
  }, [open]);

  const withPasskey = async () => {
    setBusy(true);
    try {
      const { error } = (await authClient.signIn.passkey()) as AuthResult<unknown>;
      if (error) {
        if (!isPasskeyCancelled(error)) toast.error(authErrorMessage(error, 'Conferma non riuscita'));
        return;
      }
      onDone(true);
    } finally {
      setBusy(false);
    }
  };

  const withPassword = async () => {
    setBusy(true);
    try {
      if (!needsCode) {
        const { data, error } = (await authClient.signIn.email({ email, password })) as AuthResult<{ twoFactorRedirect?: boolean }>;
        if (error) return toast.error(authErrorMessage(error, 'Conferma non riuscita'));
        if (data?.twoFactorRedirect) { setNeedsCode(true); return; }
        onDone(true);
      } else {
        const { error } = (await authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, '') })) as AuthResult<unknown>;
        if (error) return toast.error(authErrorMessage(error, 'Codice non valido'));
        onDone(true);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onDone(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Conferma che sei tu</DialogTitle>
          <DialogDescription>Serve un accesso recente per questa operazione.</DialogDescription>
        </DialogHeader>
        {hasPasskeys && (
          <Button onClick={withPasskey} disabled={busy}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Fingerprint className="mr-2 h-4 w-4" />}
            Conferma con passkey
          </Button>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="reauth-password">{needsCode ? 'Codice dell’app' : hasPasskeys ? 'Oppure con la password' : 'Password'}</Label>
          {needsCode ? (
            <Input id="reauth-password" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
          ) : (
            <Input id="reauth-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onDone(false)}>Annulla</Button>
          <Button variant="outline" onClick={withPassword} disabled={busy || (needsCode ? code.trim().length < 6 : !password)}>
            Conferma
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
