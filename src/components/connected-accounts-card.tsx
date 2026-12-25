'use client';

/**
 * M19A P5 — Settings "Connected accounts" card.
 *
 * Shows the account's authentication methods truthfully (Google connected
 * or not) and owns the Link/Unlink actions. Linking asks the P5 link-start
 * route for a LINK-mode Google transaction (the server binds it to the
 * current session user) and navigates to Google; unlinking calls the
 * identities DELETE surface. All state comes from the server — no client
 * entitlement or identity decisions.
 */
import { useEffect, useState } from 'react';
import { Link2, Unlink } from 'lucide-react';
import { api, ApiClientError } from '@/lib/client';
import { Button, Card } from '@/components/ui';
import { useToast } from '@/components/toast';
import { GoogleMark } from './google-mark';

interface ConnectedAccountsData {
  hasPassword: boolean;
  identities: Array<{ provider: string; connected: boolean; providerEmail: string; linkedAt: string }>;
}

const LINKED_PARAM_MESSAGES: Record<string, string> = {
  'GOOGLE_LINK_CONFLICT': 'That Google account is already connected to a different VoxClone account.',
  'GOOGLE_PROVIDER_ALREADY_LINKED': 'This VoxClone account already has a different Google account connected.',
  'GOOGLE_EMAIL_UNVERIFIED': 'Your Google account must have a verified email address.',
  'INVALID_CREDENTIALS': 'We couldn\u2019t complete that request. Please sign in and try again.',
};

/** Truthful copy for the last-auth-method denial (mission §14). */
export const LAST_AUTH_METHOD_COPY =
  'Add another sign-in method or set a password before disconnecting Google.';

export function ConnectedAccountsCard() {
  const { toast } = useToast();
  const [data, setData] = useState<ConnectedAccountsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [unlinking, setUnlinking] = useState(false);

  const load = async () => {
    try {
      setData(await api<ConnectedAccountsData>('/api/auth/identities'));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not load connected accounts.');
    }
  };

  useEffect(() => {
    // Surface a sanitized callback result (redirect back from Google), then
    // clean it from the URL so refresh doesn't re-show it.
    const params = new URLSearchParams(window.location.search);
    const linked = params.get('linked');
    const errCode = params.get('error');
    if (linked === 'google') toast('success', 'Google account connected.');
    else if (errCode && errCode in LINKED_PARAM_MESSAGES) toast('error', LINKED_PARAM_MESSAGES[errCode]);
    if (linked || errCode) {
      params.delete('linked');
      params.delete('error');
      const qs = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
    }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const google = data?.identities.find((i) => i.provider === 'google');
  const connected = Boolean(google);

  const beginLink = async () => {
    setLinking(true);
    setError(null);
    try {
      const res = await api<{ authorizationUrl: string }>('/api/auth/google/link/start', { method: 'POST' });
      window.location.assign(res.authorizationUrl); // real navigation to Google
    } catch (err) {
      setLinking(false);
      setError(err instanceof ApiClientError ? err.message : 'Could not start Google linking.');
    }
  };

  const unlink = async () => {
    setUnlinking(true);
    setError(null);
    try {
      await api('/api/auth/identities?provider=google', { method: 'DELETE' });
      toast('success', 'Google account disconnected.');
      await load();
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'LAST_AUTH_METHOD') {
        setError(LAST_AUTH_METHOD_COPY);
      } else {
        setError(err instanceof ApiClientError ? err.message : 'Could not disconnect Google.');
      }
    } finally {
      setUnlinking(false);
    }
  };

  return (
    <Card className="flex flex-col gap-4 p-6">
      <h2 className="font-display flex items-center gap-2 font-semibold tracking-tight">
        <Link2 className="h-5 w-5 text-signal-600 dark:text-signal-400" aria-hidden />
        Connected accounts
      </h2>

      {error && (
        <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
          {error}
        </p>
      )}

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <GoogleMark className="h-5 w-5 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-medium">Google</p>
              <p className="truncate text-xs text-ink-500 dark:text-paper-400">
                {connected ? google!.providerEmail : 'Not connected'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide ${
                connected
                  ? 'bg-meter-100 text-meter-700 dark:bg-meter-900/40 dark:text-meter-400'
                  : 'bg-ink-100 text-ink-500 dark:bg-ink-800 dark:text-paper-400'
              }`}
            >
              {connected ? 'Connected' : 'Not connected'}
            </span>
            {connected ? (
              <Button variant="secondary" size="sm" loading={unlinking} onClick={unlink}>
                <Unlink className="h-4 w-4" aria-hidden />
                Unlink Google
              </Button>
            ) : (
              <Button variant="secondary" size="sm" loading={linking} onClick={beginLink}>
                Link Google
              </Button>
            )}
          </div>
        </div>

        <p className="text-xs text-ink-500 dark:text-paper-400">
          {data?.hasPassword
            ? 'You can sign in with your email and password' + (connected ? ' or with Google.' : '.')
            : connected
              ? 'Google is your only sign-in method. Set a password in the section above to keep it available.'
              : 'Sign-in methods appear here once connected.'}
        </p>
      </div>
    </Card>
  );
}
