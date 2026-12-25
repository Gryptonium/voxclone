'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, BookOpenText, Info, KeyRound, ShieldCheck, Trash2, UserRound } from 'lucide-react';
import { api, ApiClientError, formatBytes, formatDateTime, useApi } from '@/lib/client';
import { RELEASE } from '@/lib/release';
import { Button, Card, Field, Input } from '@/components/ui';
import { SubscriptionPlanCard } from '@/components/subscription-plan-card';
import { ConnectedAccountsCard } from '@/components/connected-accounts-card';
import { AnalyticsConsentCard } from '@/components/analytics-consent-card';
import { ConfirmDialog } from '@/components/modal';
import { useToast } from '@/components/toast';

interface ConsentRecord {
  id: string;
  authorizationType: string;
  declaration: string;
  speakerName: string;
  consentedAt: string;
  profile: { id: string; name: string } | null;
}

export default function SettingsPage() {
  const router = useRouter();
  const { toast } = useToast();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [accountError, setAccountError] = useState<string | null>(null);
  const [savingAccount, setSavingAccount] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [savingPassword, setSavingPassword] = useState(false);

  // --- Pronunciation overrides (word → pronunciation-friendly spelling) ---
  const { data: pronunciationData, refresh: refreshPronunciations, loading: pronunciationsLoading } = useApi<{
    overrides: Array<{ id: string; word: string; replacement: string; createdAt: string }>;
    builtins: Record<string, string>;
  }>('/api/pronunciations');
  const pronunciations = pronunciationData?.overrides ?? [];
  const builtins = pronunciationData?.builtins ?? {};
  const customizedWords = new Set(pronunciations.map((p) => p.word));
  const [showBuiltins, setShowBuiltins] = useState(false);
  const [pronunciationWord, setPronunciationWord] = useState('');
  const [pronunciationReplacement, setPronunciationReplacement] = useState('');
  const [pronunciationError, setPronunciationError] = useState<string | null>(null);
  const [savingPronunciation, setSavingPronunciation] = useState(false);
  const [deletingPronunciationId, setDeletingPronunciationId] = useState<string | null>(null);

  // Deep-links from the studio's pronunciation tip land on #pronunciations.
  useEffect(() => {
    if (window.location.hash !== '#pronunciations') return;
    const raf = requestAnimationFrame(() => {
      document.getElementById('pronunciations')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const { data: consentData, loading: consentLoading } = useApi<{ records: ConsentRecord[] }>('/api/settings/consent');
  const { data: usageData } = useApi<{ usage: { generations: number; audioSeconds: number; storageBytes: number; monthlyGenerationLimit: number; storageQuotaBytes: number } }>('/api/usage');
  const { user } = useMe();

  const [confirmDeleteData, setConfirmDeleteData] = useState(false);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [deletingData, setDeletingData] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);

  const saveAccount = async (e: FormEvent) => {
    e.preventDefault();
    setAccountError(null);
    setSavingAccount(true);
    try {
      await api('/api/settings/account', {
        method: 'PATCH',
        body: { name: name || undefined, email: email || undefined },
      });
      toast('success', 'Account updated.');
    } catch (err) {
      setAccountError(err instanceof ApiClientError ? err.message : 'Could not update account.');
    } finally {
      setSavingAccount(false);
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setSavingPassword(true);
    try {
      await api('/api/settings/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      toast('success', 'Password changed.');
    } catch (err) {
      setPasswordError(err instanceof ApiClientError ? err.message : 'Could not change password.');
    } finally {
      setSavingPassword(false);
    }
  };

  const addPronunciation = async (e: FormEvent) => {
    e.preventDefault();
    setPronunciationError(null);
    setSavingPronunciation(true);
    try {
      await api('/api/pronunciations', {
        method: 'POST',
        body: { word: pronunciationWord, replacement: pronunciationReplacement },
      });
      setPronunciationWord('');
      setPronunciationReplacement('');
      refreshPronunciations();
      toast('success', 'Override saved — it applies to the next generation.');
    } catch (err) {
      setPronunciationError(err instanceof ApiClientError ? err.message : 'Could not save the override.');
    } finally {
      setSavingPronunciation(false);
    }
  };

  const deletePronunciation = async (id: string) => {
    setDeletingPronunciationId(id);
    try {
      await api(`/api/pronunciations/${id}`, { method: 'DELETE' });
      refreshPronunciations();
      toast('success', 'Override removed.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not delete the override.');
    } finally {
      setDeletingPronunciationId(null);
    }
  };

  /** Prefill the add form with a built-in entry so the user can tweak and
   *  save it as their own override (user entries win over built-ins). */
  const editBuiltin = (word: string, spelling: string) => {
    setPronunciationWord(word);
    setPronunciationReplacement(spelling);
    setShowBuiltins(false);
    toast('info', `Edit “${word}” above and save to customize it for your account.`);
  };

  const deleteVoiceData = async () => {
    setDeletingData(true);
    try {
      await api('/api/settings/data', { method: 'DELETE' });
      setConfirmDeleteData(false);
      toast('success', 'All voice data permanently deleted.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not delete voice data.');
    } finally {
      setDeletingData(false);
    }
  };

  const deleteAccount = async () => {
    setDeletingAccount(true);
    try {
      await api('/api/settings/account', { method: 'DELETE' });
      router.replace('/');
      router.refresh();
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not delete account.');
      setDeletingAccount(false);
      setConfirmDeleteAccount(false);
    }
  };

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Settings</h1>
        <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
          Manage your account, storage, consent records, and voice data.
        </p>
      </div>

      {/* Account */}
      <Card className="flex flex-col gap-4 p-6">
        <h2 className="font-display flex items-center gap-2 font-semibold tracking-tight">
          <UserRound className="h-5 w-5 text-signal-600 dark:text-signal-400" aria-hidden />
          Account
        </h2>
        <form onSubmit={saveAccount} className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="name">
            <Input id="name" defaultValue={user?.name ?? ''} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Email" htmlFor="email">
            <Input id="email" type="email" defaultValue={user?.email ?? ''} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          {accountError && (
            <p role="alert" className="sm:col-span-2 rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
              {accountError}
            </p>
          )}
          <div className="sm:col-span-2 flex justify-end">
            <Button type="submit" loading={savingAccount}>
              Save changes
            </Button>
          </div>
        </form>
      </Card>

      {/* About — release identity (§28: version visible in application settings/about) */}
      <Card className="flex flex-col gap-1 p-6">
        <h2 className="font-display flex items-center gap-2 font-semibold tracking-tight">
          <Info className="h-5 w-5 text-ink-400" aria-hidden />
          About
        </h2>
        <p className="mt-1 text-sm text-ink-600 dark:text-paper-300">{RELEASE.productName}</p>
        <p className="font-mono text-xs text-ink-500 dark:text-paper-400">
          Version {RELEASE.version} · Built {RELEASE.buildDate} · Commit {RELEASE.commit.slice(0, 8)}
        </p>
      </Card>

      {/* Password */}
      <Card className="flex flex-col gap-4 p-6">
        <h2 className="font-display flex items-center gap-2 font-semibold tracking-tight">
          <KeyRound className="h-5 w-5 text-signal-600 dark:text-signal-400" aria-hidden />
          Change password
        </h2>
        <form onSubmit={changePassword} className="grid gap-4">
          <Field label="Current password" htmlFor="current" required>
            <Input id="current" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required />
          </Field>
          <Field label="New password" htmlFor="new" required hint="At least 10 characters with a letter and a number.">
            <Input id="new" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
          </Field>
          {passwordError && (
            <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
              {passwordError}
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" loading={savingPassword}>
              Update password
            </Button>
          </div>
        </form>
      </Card>

      {/* M19A P5: connected accounts — Link/Unlink Google, truthful state */}
      <ConnectedAccountsCard />

      {/* M19: plan & usage — allowance meters, period, auditable ledger */}
      <SubscriptionPlanCard />

      {/* Usage */}
      {usageData && (
        <Card className="flex flex-wrap items-center justify-between gap-4 p-6">
          <div>
            <h2 className="font-semibold">Usage this month</h2>
            <p className="mt-1 font-mono text-xs text-ink-500 dark:text-paper-400">
              {usageData.usage.generations} of {usageData.usage.monthlyGenerationLimit} generations ·{' '}
              {formatBytes(usageData.usage.storageBytes)} of {formatBytes(usageData.usage.storageQuotaBytes)} storage ·{' '}
              {Math.round(usageData.usage.audioSeconds)}s audio generated
            </p>
          </div>
        </Card>
      )}

      {/* Consent records */}
      <Card className="flex flex-col gap-4 p-6">
        <h2 className="font-display flex items-center gap-2 font-semibold tracking-tight">
          <ShieldCheck className="h-5 w-5 text-meter-500" aria-hidden />
          Consent records
        </h2>
        {consentLoading ? (
          <p className="text-sm text-ink-500">Loading…</p>
        ) : (consentData?.records ?? []).length === 0 ? (
          <p className="text-sm text-ink-500 dark:text-paper-400">No consent records yet.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {(consentData?.records ?? []).map((r) => (
              <li key={r.id} className="rounded-xl border p-4 text-sm">
                <p className="font-medium">
                  {r.profile?.name ?? 'Deleted profile'} — {r.authorizationType}
                </p>
                <p className="mt-1 text-ink-600 dark:text-paper-300">{r.declaration}</p>
                <p className="mt-1 font-mono text-xs text-ink-500 dark:text-paper-400">
                  Speaker: {r.speakerName} · Consented {formatDateTime(r.consentedAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* Optional product analytics / session replay — explicit consent, off by default */}
      <AnalyticsConsentCard />

      {/* Pronunciation overrides */}
      <Card className="flex flex-col gap-4 p-6">
        <h2
          id="pronunciations"
          className="font-display flex items-center gap-2 font-semibold tracking-tight"
        >
          <BookOpenText className="h-5 w-5 text-signal-600 dark:text-signal-400" aria-hidden />
          Pronunciation overrides
        </h2>
        <p className="text-sm text-ink-500 dark:text-paper-400">
          Fix how your voices read specific words. Each override maps a word to a pronunciation-friendly spelling
          used only during synthesis — your typed text is never changed in the studio, history, or files.
        </p>
        <form onSubmit={addPronunciation} className="grid gap-3 sm:grid-cols-2">
          <Field label="Word" htmlFor="pron-word" hint="The word the model garbles, e.g. nvidia.">
            <Input
              id="pron-word"
              value={pronunciationWord}
              onChange={(e) => setPronunciationWord(e.target.value)}
              placeholder="nvidia"
              maxLength={60}
            />
          </Field>
          <Field label="Pronounced as" htmlFor="pron-replacement" hint="Spell it phonetically, e.g. en-vee-dee-uh.">
            <Input
              id="pron-replacement"
              value={pronunciationReplacement}
              onChange={(e) => setPronunciationReplacement(e.target.value)}
              placeholder="en-vee-dee-uh"
              maxLength={80}
            />
          </Field>
          {pronunciationError && (
            <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
              {pronunciationError}
            </p>
          )}
          <div className="sm:col-span-2 flex justify-end">
            <Button
              type="submit"
              loading={savingPronunciation}
              disabled={!pronunciationWord.trim() || !pronunciationReplacement.trim()}
            >
              Add override
            </Button>
          </div>
        </form>

        <div className="mt-2 border-t pt-4">
          <h3 className="mb-2 text-sm font-semibold">Your overrides</h3>
          {pronunciationsLoading ? (
            <p className="text-sm text-ink-500">Loading…</p>
          ) : pronunciations.length === 0 ? (
            <p className="text-sm text-ink-500 dark:text-paper-400">
              No overrides yet. Add one above, or customize a built-in entry below.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {pronunciations.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm">
                  <p className="min-w-0">
                    <span className="font-mono font-medium">{p.word}</span>
                    <span className="mx-2 text-ink-400 dark:text-paper-500" aria-hidden>
                      →
                    </span>
                    <span className="text-ink-600 dark:text-paper-300">{p.replacement}</span>
                    {p.word in builtins && (
                      <span className="ml-2 rounded bg-ink-100 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-ink-500 dark:bg-ink-800 dark:text-paper-400">
                        Overrides built-in
                      </span>
                    )}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Delete override for ${p.word}`}
                    loading={deletingPronunciationId === p.id}
                    onClick={() => deletePronunciation(p.id)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-4">
            <button
              type="button"
              onClick={() => setShowBuiltins((s) => !s)}
              className="text-sm font-medium text-signal-600 hover:underline dark:text-signal-400"
              aria-expanded={showBuiltins}
            >
              {showBuiltins ? 'Hide' : 'Show'} built-in dictionary ({Object.keys(builtins).length} entries)
            </button>
            {showBuiltins && (
              <ul className="mt-2 flex flex-col gap-2">
                {Object.entries(builtins)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([word, spelling]) => (
                    <li key={word} className="flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm">
                      <p className="min-w-0">
                        <span className="font-mono font-medium">{word}</span>
                        <span className="mx-2 text-ink-400 dark:text-paper-500" aria-hidden>
                          →
                        </span>
                        <span className="text-ink-600 dark:text-paper-300">{spelling}</span>
                      </p>
                      {customizedWords.has(word) ? (
                        <span className="shrink-0 font-mono text-[10px] uppercase tracking-wide text-meter-600 dark:text-meter-400">
                          Customized
                        </span>
                      ) : (
                        <Button variant="ghost" size="sm" onClick={() => editBuiltin(word, spelling)}>
                          Edit
                        </Button>
                      )}
                    </li>
                  ))}
              </ul>
            )}
          </div>
        </div>
      </Card>

      {/* Danger zone */}
      <Card className="border-rec-500/30 p-6">
        <h2 className="font-display flex items-center gap-2 font-semibold tracking-tight text-rec-700 dark:text-rec-400">
          <AlertTriangle className="h-5 w-5" aria-hidden />
          Danger zone
        </h2>
        <div className="mt-4 flex flex-col gap-4 sm:flex-row">
          <Button variant="danger" onClick={() => setConfirmDeleteData(true)}>
            Delete all voice data
          </Button>
          <Button variant="secondary" className="!text-rec-600 dark:!text-rec-400" onClick={() => setConfirmDeleteAccount(true)}>
            Delete account permanently
          </Button>
        </div>
        <p className="mt-3 text-xs text-ink-500 dark:text-paper-400">
          Deleting voice data removes all samples, profiles, consent records, generation audio, and provider-side voices.
          Deleting your account does the same and removes your login.
        </p>
      </Card>

      <ConfirmDialog
        open={confirmDeleteData}
        onClose={() => setConfirmDeleteData(false)}
        onConfirm={deleteVoiceData}
        loading={deletingData}
        title="Delete all voice data?"
        description="All voice profiles, samples, consent records, and generated audio will be permanently removed — including from the voice provider. Your account stays."
      />
      <ConfirmDialog
        open={confirmDeleteAccount}
        onClose={() => setConfirmDeleteAccount(false)}
        onConfirm={deleteAccount}
        loading={deletingAccount}
        title="Delete account permanently?"
        description="Your account and every trace of your voice data — profiles, samples, consent records, generations, and usage — will be permanently deleted. This cannot be undone."
      />
    </div>
  );
}

import { useSession } from '@/lib/client';

function useMe() {
  const { user } = useSession();
  return { user };
}
