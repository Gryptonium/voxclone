'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Flag, ShieldAlert } from 'lucide-react';
import { api, ApiClientError } from '@/lib/client';
import { Button, Card, Field, Input, Select, Textarea } from '@/components/ui';
import { ThemeToggle } from '@/components/theme-toggle';
import { DisclosureBanner } from '@/components/disclosure-banner';
import { Brand } from '@/components/brand';

const REASONS = [
  { value: 'impersonation', label: 'Voice impersonates me or someone else' },
  { value: 'unauthorized_use', label: 'Voice used without authorization' },
  { value: 'misleading_content', label: 'Generated audio used to deceive' },
  { value: 'other', label: 'Other concern' },
];

export default function AbusePage() {
  const [reason, setReason] = useState('impersonation');
  const [voiceProfileId, setVoiceProfileId] = useState('');
  const [email, setEmail] = useState('');
  const [details, setDetails] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [sending, setSending] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      await api('/api/abuse', {
        method: 'POST',
        body: {
          reason,
          voiceProfileId: voiceProfileId.trim() || undefined,
          email: email.trim() || undefined,
          details: details.trim() || undefined,
        },
      });
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not submit the report.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-paper-50 dark:bg-ink-950">
      <DisclosureBanner />
      <header className="mx-auto flex h-16 w-full max-w-3xl items-center justify-between px-4">
        <Brand />
        <ThemeToggle />
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10">
        {submitted ? (
          <Card className="flex flex-col items-center gap-4 p-10 text-center">
            <ShieldAlert className="h-12 w-12 text-meter-500" aria-hidden />
            <h1 className="font-display text-xl font-bold tracking-tight">Report submitted</h1>
            <p className="max-w-md text-sm text-ink-500 dark:text-paper-400">
              Thank you. Your report has been recorded with the reason and any details you provided. Our team reviews
              reports and may take action, including removing voice profiles that violate our responsible-use policy.
            </p>
            <Link href="/" className="btn-secondary">
              Back to home
            </Link>
          </Card>
        ) : (
          <Card className="p-8">
            <h1 className="font-display flex items-center gap-2 text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">
              <Flag className="h-6 w-6 text-rec-500" aria-hidden />
              Report suspected misuse
            </h1>
            <p className="mt-2 text-sm text-ink-500 dark:text-paper-400">
              Found a voice profile or generated audio that impersonates someone without authorization, or is used to
              deceive? Tell us about it. Reports may be submitted anonymously; adding an email lets us follow up.
            </p>

            <form onSubmit={submit} className="mt-6 flex flex-col gap-4" noValidate>
              <Field label="What happened?" htmlFor="reason" required>
                <Select id="reason" value={reason} onChange={(e) => setReason(e.target.value)}>
                  {REASONS.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Voice profile ID (optional)" htmlFor="voiceId" hint="Found in the profile page URL: /voices/{id}.">
                <Input id="voiceId" value={voiceProfileId} onChange={(e) => setVoiceProfileId(e.target.value)} placeholder="UUID" />
              </Field>
              <Field label="Contact email (optional)" htmlFor="email">
                <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
              </Field>
              <Field label="Details" htmlFor="details" hint="What happened, who is affected, links if relevant (max 2000 characters).">
                <Textarea id="details" value={details} onChange={(e) => setDetails(e.target.value)} maxLength={2000} className="min-h-32" />
              </Field>

              {error && (
                <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
                  {error}
                </p>
              )}

              <div className="flex justify-end">
                <Button type="submit" loading={sending}>
                  Submit report
                </Button>
              </div>
            </form>
          </Card>
        )}
      </main>
    </div>
  );
}
