'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  AudioWaveform,
  BookOpen,
  CheckCircle2,
  History as HistoryIcon,
  LayoutDashboard,
  LogOut,
  Menu,
  Mic2,
  Settings,
  ShieldCheck,
  Stethoscope,
  X,
} from 'lucide-react';
import { api, useSession } from '@/lib/client';
import { RELEASE } from '@/lib/release';
import { FullPageLoader, cn } from '@/components/ui';
import { ThemeToggle } from '@/components/theme-toggle';
import { DisclosureBanner } from '@/components/disclosure-banner';
import { Brand } from '@/components/brand';

const NAV_ITEMS = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/courses', label: 'Courses', icon: BookOpen },
  { href: '/quality-lab', label: 'Quality Lab', icon: CheckCircle2 },
  { href: '/voices', label: 'Voice profiles', icon: Mic2 },
  { href: '/studio', label: 'Studio', icon: AudioWaveform },
  { href: '/history', label: 'History', icon: HistoryIcon },
  { href: '/server-status', label: 'Server', icon: Activity },
  { href: '/diagnostics', label: 'Diagnostics', icon: Stethoscope },
  { href: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { user, loading } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [healthOk, setHealthOk] = useState<boolean | null>(null);

  useEffect(() => {
    if (!loading && !user) router.replace('/login');
  }, [loading, user, router]);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  // Poll the provider health endpoint so the sidebar dot reflects live status.
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const res = await api<{ ok: boolean }>('/api/provider/health');
        if (!cancelled) setHealthOk(res.ok);
      } catch {
        if (!cancelled) setHealthOk(false);
      }
    };
    void check();
    const t = setInterval(check, 30_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [user]);

  const logout = async () => {
    setLoggingOut(true);
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } finally {
      router.replace('/login');
    }
  };

  if (loading || !user) return <FullPageLoader label="Checking your session…" />;

  const navItems = user.role === 'admin' ? [...NAV_ITEMS, { href: '/admin', label: 'Admin', icon: ShieldCheck }] : NAV_ITEMS;

  const nav = (
    <nav aria-label="Primary" className="flex flex-col gap-1">
      {navItems.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'flex items-center gap-3 rounded-lg border-l-2 px-3 py-2 text-sm font-medium transition',
              active
                ? 'border-signal-500 bg-signal-500/10 text-signal-700 dark:border-signal-400 dark:bg-signal-400/10 dark:text-signal-300'
                : 'border-transparent text-ink-600 hover:bg-ink-100 hover:text-ink-900 dark:text-paper-300 dark:hover:bg-ink-800 dark:hover:text-paper-50'
            )}
          >
            <Icon className="h-5 w-5 shrink-0" aria-hidden />
            <span className="flex items-center gap-1.5">
              {item.label}
              {item.href === '/server-status' && healthOk !== null && (
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: healthOk ? '#22c55e' : '#ef4444' }}
                  aria-label={healthOk ? 'Voice server connected' : 'Voice server unreachable'}
                />
              )}
            </span>
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="flex min-h-screen flex-col">
      <DisclosureBanner />
      <header className="sticky top-0 z-40 border-b bg-paper-50/85 backdrop-blur dark:bg-ink-950/85">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="btn-ghost p-2 lg:hidden"
              onClick={() => setMobileOpen((o) => !o)}
              aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={mobileOpen}
            >
              {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <Brand compact />
          </div>
          <div className="flex items-center gap-2">
            <ThemeToggle />
            <span className="hidden font-mono text-xs uppercase tracking-[0.14em] text-ink-500 md:inline dark:text-paper-400">
              {user.name}
            </span>
            <button type="button" className="btn-secondary !px-3 !py-1.5" onClick={logout} disabled={loggingOut}>
              <LogOut className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Log out</span>
            </button>
          </div>
        </div>
        {mobileOpen && <div className="border-t px-4 py-3 lg:hidden">{nav}</div>}
      </header>

      <div className="mx-auto flex w-full max-w-7xl flex-1 gap-6 px-4 py-6">
        <aside className="hidden w-52 shrink-0 lg:block">
          <div className="sticky top-20">{nav}</div>
        </aside>
        <main className="min-w-0 flex-1">{children}</main>
      </div>

      <footer className="border-t py-6 text-center text-xs text-ink-500 dark:text-paper-500">
        <p>
          VoxClone Studio v{RELEASE.version} — consent-based AI voice cloning. Generated audio is AI-created and labeled as such. Used
          without authorization? <Link className="font-medium underline" href="/abuse">Report it</Link>.
        </p>
      </footer>
    </div>
  );
}
