'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Menu, X } from 'lucide-react';
import { useSession } from '@/lib/client';
import { Button, cn } from '@/components/ui';
import { ThemeToggle } from '@/components/theme-toggle';
import { Brand } from '@/components/brand';

const LINKS = [
  { href: '#how-it-works', label: 'How it works' },
  { href: '#safety', label: 'Safety' },
  { href: '#features', label: 'Features' },
  { href: '#faq', label: 'FAQ' },
];

export function SiteNav() {
  const { user, loading } = useSession();
  const [open, setOpen] = useState(false);

  return (
    <header className="sticky top-0 z-40 border-b bg-paper-50/85 backdrop-blur dark:bg-ink-950/85">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4">
        <Brand />

        <nav aria-label="Landing" className="hidden items-center gap-1 md:flex">
          {LINKS.map((l) => (
            <a
              key={l.href}
              href={l.href}
              className="rounded-lg px-3 py-2 font-mono text-xs font-medium uppercase tracking-[0.16em] text-ink-600 transition hover:bg-ink-100 hover:text-ink-900 dark:text-paper-400 dark:hover:bg-ink-800 dark:hover:text-paper-50"
            >
              {l.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <ThemeToggle />
          <div className="hidden items-center gap-2 md:flex">
            {loading ? null : user ? (
              <Link href="/dashboard">
                <Button size="sm">Open dashboard</Button>
              </Link>
            ) : (
              <>
                <Link href="/login">
                  <Button variant="ghost" size="sm">
                    Log in
                  </Button>
                </Link>
                <Link href="/register">
                  <Button size="sm">Get started</Button>
                </Link>
              </>
            )}
          </div>
          <button
            type="button"
            className="btn-ghost p-2 md:hidden"
            onClick={() => setOpen((o) => !o)}
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      <div className={cn('border-t px-4 py-3 md:hidden', open ? 'block' : 'hidden')}>
        <nav aria-label="Landing mobile" className="flex flex-col gap-2">
          {LINKS.map((l) => (
            <a
              key={l.href}
              href={l.href}
              className="rounded-lg px-3 py-2 font-mono text-sm font-medium uppercase tracking-[0.16em] text-ink-600 hover:bg-ink-100 dark:text-paper-400 dark:hover:bg-ink-800"
            >
              {l.label}
            </a>
          ))}
          <div className="flex gap-2 pt-2">
            {user ? (
              <Link href="/dashboard" className="flex-1">
                <Button className="w-full">Dashboard</Button>
              </Link>
            ) : (
              <>
                <Link href="/login" className="flex-1">
                  <Button variant="secondary" className="w-full">
                    Log in
                  </Button>
                </Link>
                <Link href="/register" className="flex-1">
                  <Button className="w-full">Get started</Button>
                </Link>
              </>
            )}
          </div>
        </nav>
      </div>
    </header>
  );
}
