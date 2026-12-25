'use client';

import { useState } from 'react';
import { Ban, ShieldCheck, ShieldOff, UserX, CreditCard } from 'lucide-react';
import { api, formatBytes, formatDate, useApi, useSession, ApiClientError } from '@/lib/client';
import { Badge, Button, Card, EmptyState, FullPageLoader, Spinner } from '@/components/ui';
import { ConfirmDialog, Modal } from '@/components/modal';
import { useToast } from '@/components/toast';

interface AdminUser {
  id: string;
  email: string;
  name: string;
  role: string;
  createdAt: string;
  deletedAt: string | null;
  profileCount: number;
  generationCount: number;
  usage: { generations: number; audioSeconds: number; storageBytes: number };
  subscription: {
    planId: string;
    status: string;
    currentPeriodEnd: string;
    remainingCredits: number;
    usedCredits: number;
    allowanceCredits: number;
  } | null;
}

// Canonical plan catalogue ids (mirror of src/lib/plans.ts, which is
// server-only and cannot be imported here). Display values only — every
// actual authorization decision stays on the server.
const PLAN_TIERS = [
  { id: 'FREE', name: 'Free' },
  { id: 'CREATOR', name: 'Creator' },
  { id: 'PRO', name: 'Pro' },
  { id: 'STUDIO', name: 'Studio' },
  { id: 'BUSINESS', name: 'Business' },
] as const;

function planBadge(planId: string, status: string) {
  if (status !== 'active' && status !== 'trialing') {
    return <Badge tone="red">{planId} · {status}</Badge>;
  }
  switch (planId) {
    case 'FREE': return <Badge tone="gray">Free</Badge>;
    case 'CREATOR': return <Badge tone="blue">Creator</Badge>;
    case 'PRO': return <Badge tone="violet">Pro ★</Badge>;
    case 'STUDIO': return <Badge tone="green">Studio</Badge>;
    case 'BUSINESS': return <Badge tone="amber">Business</Badge>;
    default: return <Badge tone="gray">{planId}</Badge>;
  }
}

export default function AdminPage() {
  const { user: sessionUser, loading: sessionLoading } = useSession();
  const { data, loading, refresh } = useApi<{ users: AdminUser[] }>('/api/admin/users');
  const { toast } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AdminUser | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [planTarget, setPlanTarget] = useState<AdminUser | null>(null);
  const [planValue, setPlanValue] = useState<string>('FREE');
  const [creditValue, setCreditValue] = useState<string>('');
  const [creditNote, setCreditNote] = useState<string>('');
  const [planBusy, setPlanBusy] = useState(false);

  if (sessionLoading) return <FullPageLoader label="Checking your session…" />;
  if (sessionUser?.role !== 'admin') {
    return (
      <div className="flex flex-col gap-8">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Admin</h1>
          <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">Restricted area.</p>
        </div>
        <EmptyState
          icon={<ShieldOff className="h-10 w-10" aria-hidden />}
          title="Administrators only"
          description="You need the admin role to manage users, roles, and account access."
        />
      </div>
    );
  }

  const users = data?.users ?? [];
  const adminCount = users.filter((u) => u.role === 'admin' && !u.deletedAt).length;
  const revokedCount = users.filter((u) => u.deletedAt).length;

  const setRole = async (target: AdminUser, role: 'user' | 'admin') => {
    setBusyId(target.id);
    try {
      await api(`/api/admin/users/${target.id}`, { method: 'PATCH', body: { role } });
      toast('success', role === 'admin' ? `${target.name} is now an administrator.` : `${target.name} is no longer an administrator.`);
      refresh();
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not update the role.');
    } finally {
      setBusyId(null);
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await api(`/api/admin/users/${revokeTarget.id}/revoke`, { method: 'POST' });
      toast('success', `${revokeTarget.name}’s account was revoked and their voice data deleted.`);
      setRevokeTarget(null);
      refresh();
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not revoke the account.');
    } finally {
      setRevoking(false);
    }
  };

  const openPlanManager = (u: AdminUser) => {
    setPlanTarget(u);
    setPlanValue(u.subscription?.planId ?? 'FREE');
    setCreditValue('');
    setCreditNote('');
  };

  const applyPlanChange = async () => {
    if (!planTarget || planValue === planTarget.subscription?.planId) return;
    setPlanBusy(true);
    try {
      const res = await api<{ previousPlan: string; newPlan: string }>(
        `/api/admin/users/${planTarget.id}/subscription`,
        { method: 'POST', body: { action: 'change_plan', planId: planValue } },
      );
      toast('success', `${planTarget.name}: ${res.previousPlan} → ${res.newPlan}. Change is audited in the ledger.`);
      refresh();
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not change the plan.');
    } finally {
      setPlanBusy(false);
    }
  };

  const applyCreditGrant = async () => {
    if (!planTarget) return;
    const delta = Number(creditValue);
    if (!Number.isInteger(delta) || delta === 0) {
      toast('error', 'Enter a non-zero whole number of credits (negative to debit).');
      return;
    }
    setPlanBusy(true);
    try {
      await api(`/api/admin/users/${planTarget.id}/subscription`, {
        method: 'POST',
        body: { action: 'grant_credits', deltaCredits: delta, ...(creditNote.trim() ? { note: creditNote.trim() } : {}) },
      });
      toast('success', `${planTarget.name}: ${delta > 0 ? 'granted' : 'debited'} ${Math.abs(delta)} credits. Grant is audited in the ledger.`);
      setCreditValue('');
      setCreditNote('');
      refresh();
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not adjust credits.');
    } finally {
      setPlanBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">Admin</h1>
        <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
          Manage user accounts, administrator roles, and revoked access.
        </p>
      </div>

      {/* Overview cards */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-5">
          <p className="font-display text-2xl font-bold">{users.length}</p>
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Total users</p>
        </Card>
        <Card className="p-5">
          <p className="font-display text-2xl font-bold">{adminCount}</p>
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Administrators</p>
        </Card>
        <Card className="p-5">
          <p className="font-display text-2xl font-bold">{revokedCount}</p>
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">Revoked</p>
        </Card>
      </div>

      {/* Users */}
      <Card className="overflow-hidden">
        <div className="border-b border-ink-100 px-5 py-4 dark:border-ink-800">
          <h2 className="font-display text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">Users</h2>
        </div>
        {loading ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : users.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-ink-500 dark:text-paper-400">No users found.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">
                  <th className="px-5 py-3 font-medium">User</th>
                  <th className="px-3 py-3 font-medium">Role</th>
                  <th className="px-3 py-3 font-medium">Plan</th>
                  <th className="px-3 py-3 text-right font-medium">Profiles</th>
                  <th className="px-3 py-3 text-right font-medium">Generations</th>
                  <th className="px-3 py-3 text-right font-medium">This month</th>
                  <th className="px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
                {users.map((u) => {
                  const revoked = Boolean(u.deletedAt);
                  const isSelf = u.id === sessionUser?.id;
                  return (
                    <tr
                      key={u.id}
                      className={revoked ? 'opacity-50' : undefined}
                    >
                      <td className="px-5 py-3">
                        <p className="font-medium text-ink-900 dark:text-paper-50">
                          {u.name}
                          {isSelf && <span className="ml-2 text-xs text-ink-400 dark:text-paper-500">(you)</span>}
                        </p>
                        <p className="text-xs text-ink-500 dark:text-paper-400">
                          {u.email} · joined {formatDate(u.createdAt)}
                        </p>
                      </td>
                      <td className="px-3 py-3">
                        {revoked ? (
                          <Badge tone="red">Revoked</Badge>
                        ) : u.role === 'admin' ? (
                          <Badge tone="violet">Administrator</Badge>
                        ) : (
                          <Badge tone="gray">User</Badge>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        {u.subscription ? (
                          <div>
                            {planBadge(u.subscription.planId, u.subscription.status)}
                            <p className="mt-0.5 text-xs text-ink-500 dark:text-paper-400">
                              {u.subscription.remainingCredits.toLocaleString()} / {u.subscription.allowanceCredits.toLocaleString()} cr
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs text-ink-400 dark:text-paper-500">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right text-ink-700 dark:text-paper-200">{u.profileCount}</td>
                      <td className="px-3 py-3 text-right text-ink-700 dark:text-paper-200">{u.generationCount}</td>
                      <td className="px-3 py-3 text-right text-ink-700 dark:text-paper-200">
                        {u.usage.generations}
                        <span className="ml-1 text-xs text-ink-400 dark:text-paper-500">
                          · {formatBytes(u.usage.storageBytes)}
                        </span>
                      </td>
                      <td className="px-5 py-3">
                        {revoked ? (
                          <p className="text-right text-xs text-ink-400 dark:text-paper-500">Account revoked</p>
                        ) : (
                          <div className="flex justify-end gap-2">
                            {u.role === 'admin' ? (
                              <Button variant="secondary" size="sm" onClick={() => setRole(u, 'user')} disabled={isSelf || busyId === u.id} loading={busyId === u.id}>
                                <ShieldOff className="h-4 w-4" aria-hidden />
                                Demote
                              </Button>
                            ) : (
                              <Button variant="secondary" size="sm" onClick={() => setRole(u, 'admin')} disabled={busyId === u.id} loading={busyId === u.id}>
                                <ShieldCheck className="h-4 w-4" aria-hidden />
                                Promote
                              </Button>
                            )}
                            <Button variant="secondary" size="sm" onClick={() => openPlanManager(u)} disabled={busyId === u.id}>
                              <CreditCard className="h-4 w-4" aria-hidden />
                              Plan
                            </Button>
                            <Button variant="danger" size="sm" onClick={() => setRevokeTarget(u)} disabled={isSelf}>
                              <UserX className="h-4 w-4" aria-hidden />
                              Revoke
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(planTarget)}
        onClose={() => !planBusy && setPlanTarget(null)}
        title={`Plan & credits — ${planTarget?.name ?? ''}`}
        size="md"
      >
        {planTarget && (
          <div className="flex flex-col gap-5">
            <div className="rounded-lg border border-ink-100 p-3 text-sm dark:border-ink-800">
              {planTarget.subscription ? (
                <>
                  <p className="font-medium text-ink-900 dark:text-paper-50">
                    Current: {planTarget.subscription.planId} · {planTarget.subscription.status}
                  </p>
                  <p className="mt-1 text-xs text-ink-500 dark:text-paper-400">
                    {planTarget.subscription.usedCredits.toLocaleString()} / {planTarget.subscription.allowanceCredits.toLocaleString()} credits used · resets {formatDate(planTarget.subscription.currentPeriodEnd)}
                  </p>
                </>
              ) : (
                <p className="text-ink-500 dark:text-paper-400">No subscription row yet (will be provisioned on first use).</p>
              )}
            </div>

            <div>
              <label htmlFor="admin-plan-select" className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">
                Change plan (effective immediately)
              </label>
              <div className="mt-2 flex gap-2">
                <select
                  id="admin-plan-select"
                  value={planValue}
                  onChange={(e) => setPlanValue(e.target.value)}
                  className="flex-1 rounded-lg border border-ink-200 bg-paper-50 px-3 py-2 text-sm dark:border-ink-700 dark:bg-ink-900"
                >
                  {PLAN_TIERS.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
                  ))}
                </select>
                <Button onClick={applyPlanChange} loading={planBusy} disabled={planBusy || planValue === planTarget.subscription?.planId}>
                  Apply
                </Button>
              </div>
            </div>

            <div className="border-t pt-4 dark:border-ink-800">
              <label htmlFor="admin-credit-input" className="font-mono text-[11px] uppercase tracking-[0.14em] text-ink-500 dark:text-paper-400">
                Adjust credits (signed whole number; negative debits)
              </label>
              <div className="mt-2 flex gap-2">
                <input
                  id="admin-credit-input"
                  type="number"
                  step="1"
                  value={creditValue}
                  onChange={(e) => setCreditValue(e.target.value)}
                  placeholder="e.g. 500 or -100"
                  className="w-40 rounded-lg border border-ink-200 bg-paper-50 px-3 py-2 text-sm dark:border-ink-700 dark:bg-ink-900"
                />
                <input
                  type="text"
                  value={creditNote}
                  onChange={(e) => setCreditNote(e.target.value)}
                  placeholder="Note (optional, audited)"
                  className="flex-1 rounded-lg border border-ink-200 bg-paper-50 px-3 py-2 text-sm dark:border-ink-700 dark:bg-ink-900"
                />
                <Button variant="secondary" onClick={applyCreditGrant} loading={planBusy} disabled={planBusy}>
                  Adjust
                </Button>
              </div>
              <p className="mt-2 text-xs text-ink-400 dark:text-paper-500">
                Every plan change and credit adjustment writes an auditable usage-ledger event.
              </p>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => !revoking && setRevokeTarget(null)}
        onConfirm={confirmRevoke}
        loading={revoking}
        title="Revoke account"
        confirmLabel="Revoke & delete data"
        description={
          <>
            This immediately <strong>blocks sign-in</strong> and <strong>permanently deletes</strong>{' '}
            {revokeTarget?.name}’s voice profiles, samples, consent records, and generated audio. This cannot be
            undone. Proceed only for confirmed abuse.
          </>
        }
      />
    </div>
  );
}
