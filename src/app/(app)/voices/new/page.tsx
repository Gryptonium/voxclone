'use client';

import { useMemo, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { CheckCircle2, FileAudio, Mic2, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { api, ApiClientError, formatBytes, formatDuration, useApi } from '@/lib/client';
import { asDenial, type DenialInfo } from '@/lib/display';
import { DenialCard } from '@/components/denial-card';
import { Button, Card, Field, Input, Select, Textarea } from '@/components/ui';
import { Recorder } from '@/components/recorder';
import { useToast } from '@/components/toast';
import { AUTHORIZATION_TYPE_LABELS, AUTHORIZATION_TYPES } from '@/lib/constants-public';

interface ConfigData {
  config: {
    limits: {
      minSampleSeconds: number;
      maxSampleSeconds: number;
      maxSamplesPerProfile: number;
      maxSampleBytes: number;
    };
    languages: Array<{ code: string; label: string }>;
  };
}

interface Sample {
  id: string;
  originalFilename: string;
  durationSeconds: number;
  format: string;
  sizeBytes: number;
}

type Step = 1 | 2 | 3 | 'done';

const ALLOWED_EXTS = ['.wav', '.mp3', '.m4a', '.webm'];

export default function NewVoicePage() {
  const { data: configData } = useApi<ConfigData>('/api/config');
  const limits = configData?.config.limits;
  const languages = configData?.config.languages ?? [{ code: 'en-US', label: 'English (US)' }];
  const { toast } = useToast();

  const [step, setStep] = useState<Step>(1);
  const [profileId, setProfileId] = useState<string | null>(null);

  // Step 1 — details
  const [name, setName] = useState('');
  const [speakerName, setSpeakerName] = useState('');
  const [description, setDescription] = useState('');
  const [language, setLanguage] = useState('en-US');
  const [detailsError, setDetailsError] = useState<string | null>(null);
  // M19: structured enforcement denial (e.g. VOICE_LIMIT_REACHED) rendered by DenialCard.
  const [detailsDenial, setDetailsDenial] = useState<DenialInfo | null>(null);
  const [creating, setCreating] = useState(false);

  // Step 2 — samples
  const [samples, setSamples] = useState<Sample[]>([]);
  // Advisory quality warnings per sample id (duration/loudness/clipping),
  // surfaced under each row so a bad reference is caught before cloning.
  const [sampleWarnings, setSampleWarnings] = useState<Record<string, string[]>>({});
  const [uploading, setUploading] = useState(false);
  const [sampleError, setSampleError] = useState<string | null>(null);

  // Step 3 — consent
  const [authType, setAuthType] = useState<string>('SELF');
  const [declaration, setDeclaration] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [submittingConsent, setSubmittingConsent] = useState(false);

  const maxSamples = limits?.maxSamplesPerProfile ?? 8;
  const maxBytes = limits?.maxSampleBytes ?? 25 * 1024 * 1024;
  const minSeconds = limits?.minSampleSeconds ?? 5;
  const maxSeconds = limits?.maxSampleSeconds ?? 600;

  const audioAccepted = useMemo(() => `audio/*,.wav,.mp3,.m4a,.webm`, []);

  // ------------------------------------------------------------- step 1
  const createProfile = async (e: FormEvent) => {
    e.preventDefault();
    setDetailsError(null);
    setDetailsDenial(null);
    if (name.trim().length < 2 || speakerName.trim().length < 2) {
      setDetailsError('Please provide both a profile name and the speaker’s name.');
      return;
    }
    setCreating(true);
    try {
      const res = await api<{ profile: { id: string } }>('/api/voices', {
        method: 'POST',
        body: { name: name.trim(), speakerName: speakerName.trim(), description: description.trim(), language },
      });
      setProfileId(res.profile.id);
      setStep(2);
      toast('success', 'Voice profile created. Now add voice samples.');
    } catch (err) {
      // M19: plan-limit denials render with plan context and View Plans; other
      // failures keep the existing message handling.
      const denial = asDenial(err);
      setDetailsDenial(denial);
      setDetailsError(err instanceof ApiClientError ? err.message : 'Could not create the profile.');
    } finally {
      setCreating(false);
    }
  };

  // ------------------------------------------------------------- step 2
  const uploadFile = async (file: File) => {
    if (!profileId) return;
    setSampleError(null);
    const lower = file.name.toLowerCase();
    if (!ALLOWED_EXTS.some((ext) => lower.endsWith(ext))) {
      setSampleError('Unsupported format. Allowed: WAV, MP3, M4A, WebM.');
      return;
    }
    if (file.size > maxBytes) {
      setSampleError(`File is too large (max ${Math.round(maxBytes / 1024 / 1024)} MB).`);
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await api<{ sample: Sample; quality?: { warnings?: string[] } }>(
        `/api/voices/${profileId}/samples`,
        { method: 'POST', form }
      );
      setSamples((prev) => [...prev, res.sample]);
      setSampleWarnings((prev) => ({ ...prev, [res.sample.id]: res.quality?.warnings ?? [] }));
      toast('success', `Sample “${res.sample.originalFilename}” uploaded and validated.`);
    } catch (err) {
      setSampleError(err instanceof ApiClientError ? err.message : 'Upload failed.');
      if (err instanceof ApiClientError && err.details && typeof err.details === 'object') {
        // Show server-side detail for short-duration etc.
        const det = err.details as { message?: string };
        if (det.message) setSampleError(det.message);
      }
    } finally {
      setUploading(false);
    }
  };

  const deleteSample = async (sampleId: string) => {
    if (!profileId) return;
    try {
      await api(`/api/voices/${profileId}/samples/${sampleId}`, { method: 'DELETE' });
      setSamples((prev) => prev.filter((s) => s.id !== sampleId));
      setSampleWarnings((prev) => {
        const next = { ...prev };
        delete next[sampleId];
        return next;
      });
      toast('success', 'Sample deleted.');
    } catch (err) {
      toast('error', err instanceof ApiClientError ? err.message : 'Could not delete the sample.');
    }
  };

  // ------------------------------------------------------------- step 3
  const submitConsent = async (e: FormEvent) => {
    e.preventDefault();
    if (!profileId) return;
    setConsentError(null);
    if (!agreed) {
      setConsentError('You must confirm the consent statement to continue.');
      return;
    }
    setSubmittingConsent(true);
    try {
      await api(`/api/voices/${profileId}/consent`, {
        method: 'POST',
        body: { speakerName: speakerName.trim(), authorizationType: authType, declaration: declaration.trim(), agreed },
      });
      setStep('done');
      toast('success', 'Consent recorded. Your voice is ready to use.');
    } catch (err) {
      setConsentError(err instanceof ApiClientError ? err.message : 'Could not record consent.');
    } finally {
      setSubmittingConsent(false);
    }
  };

  // ------------------------------------------------------------- render
  const steps = [
    { n: 1, label: 'Details' },
    { n: 2, label: 'Samples' },
    { n: 3, label: 'Consent' },
  ];

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">New voice profile</h1>
        <p className="mt-1 text-sm text-ink-500 dark:text-paper-400">
          You may only create voices you own or have explicit authorization to use.
        </p>
      </div>

      {/* Stepper */}
      <ol aria-label="Progress" className="flex items-center gap-2">
        {steps.map((s, i) => {
          const current = step === s.n || (step === 'done' && s.n === 3);
          const done = step === 2 && s.n === 1 ? true : step === 3 && s.n < 3 ? true : step === 'done' && s.n < 3;
          return (
            <li key={s.n} className="flex flex-1 items-center gap-2">
              <span
                aria-current={current ? 'step' : undefined}
                className={
                  current
                    ? 'flex h-7 w-7 items-center justify-center rounded-full bg-signal-500 font-mono text-xs font-bold text-ink-950'
                    : done
                      ? 'flex h-7 w-7 items-center justify-center rounded-full bg-meter-500 font-mono text-xs font-bold text-white'
                      : 'flex h-7 w-7 items-center justify-center rounded-full bg-ink-200 font-mono text-xs font-bold text-ink-600 dark:bg-ink-800 dark:text-paper-300'
                }
              >
                {done ? <CheckCircle2 className="h-4 w-4" aria-hidden /> : s.n}
              </span>
              <span className="font-mono text-xs font-medium uppercase tracking-[0.12em] text-ink-600 dark:text-paper-300">{s.label}</span>
              {i < steps.length - 1 && <span className="h-px flex-1 bg-ink-200 dark:bg-ink-800" aria-hidden />}
            </li>
          );
        })}
      </ol>

      {/* Step 1 — details */}
      {step === 1 && (
        <Card className="p-6">
          <form onSubmit={createProfile} className="flex flex-col gap-4">
            <Field label="Profile name" htmlFor="name" required hint="A name you will recognize, e.g. “My narration voice”.">
              <Input id="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
            </Field>
            <Field
              label="Speaker’s name"
              htmlFor="speaker"
              required
              hint="The real name of the person whose voice this is."
            >
              <Input id="speaker" value={speakerName} onChange={(e) => setSpeakerName(e.target.value)} maxLength={80} required />
            </Field>
            <Field
              label="Description"
              htmlFor="description"
              hint="Optional — intended use, recording conditions, etc. (max 500 characters)."
            >
              <Textarea id="description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
            </Field>
            <Field label="Default language" htmlFor="language">
              <Select id="language" value={language} onChange={(e) => setLanguage(e.target.value)}>
                {languages.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </Select>
            </Field>

            {detailsDenial && <DenialCard denial={detailsDenial} className="mb-3" />}

            {detailsError && (
              <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
                {detailsError}
              </p>
            )}

            <div className="flex justify-end">
              <Button type="submit" loading={creating}>
                Continue to samples
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Step 2 — samples */}
      {step === 2 && (
        <div className="flex flex-col gap-4">
          <Card className="p-6">
            <h2 className="font-display flex items-center gap-2 text-lg font-semibold tracking-tight">
              <Mic2 className="h-5 w-5 text-signal-600 dark:text-signal-400" aria-hidden />
              Record or upload voice samples
            </h2>
            <p className="mt-2 text-sm text-ink-500 dark:text-paper-400">
              Aim for several minutes of clear, continuous speech recorded in a quiet environment. Each sample must be
              between {minSeconds} seconds and {Math.round(maxSeconds / 60)} minutes, and you can add up to {maxSamples}{' '}
              samples. Files are validated and normalized on the server.
            </p>
            <div className="mt-4">
              <Recorder onRecorded={(file) => uploadFile(file)} maxSeconds={maxSeconds} />
            </div>

            <div className="mt-5 flex items-center gap-3">
              <span className="h-px flex-1 bg-ink-200 dark:bg-ink-800" aria-hidden />
              <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-ink-400 dark:text-paper-500">or upload a file</span>
              <span className="h-px flex-1 bg-ink-200 dark:bg-ink-800" aria-hidden />
            </div>

            <label className="mt-5 flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center transition hover:border-signal-400 hover:bg-signal-500/5 dark:hover:bg-signal-400/10">
              <Upload className="h-8 w-8 text-ink-400 dark:text-paper-500" aria-hidden />
              <span className="text-sm font-medium">Choose an audio file</span>
              <span className="font-mono text-xs text-ink-500 dark:text-paper-400">WAV · MP3 · M4A · WebM</span>
              <input
                type="file"
                accept={audioAccepted}
                className="sr-only"
                disabled={uploading || samples.length >= maxSamples}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void uploadFile(file);
                  e.target.value = '';
                }}
              />
            </label>

            {sampleError && (
              <p role="alert" className="mt-3 rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
                {sampleError}
              </p>
            )}

            <div className="mt-3 font-mono text-xs text-ink-500 dark:text-paper-400">
              {uploading ? 'Uploading and validating…' : `${samples.length} of ${maxSamples} samples uploaded`}
            </div>
          </Card>

          {samples.length > 0 && (
            <Card className="divide-y">
              {samples.map((s) => {
                const warnings = sampleWarnings[s.id] ?? [];
                return (
                  <div key={s.id} className="flex items-center justify-between gap-3 p-4">
                    <div className="flex min-w-0 items-center gap-3">
                      <FileAudio className="h-5 w-5 shrink-0 text-ink-400 dark:text-paper-500" aria-hidden />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{s.originalFilename}</p>
                        <p className="font-mono text-xs text-ink-500 dark:text-paper-400">
                          {s.format.toUpperCase()} · {formatDuration(s.durationSeconds)} · {formatBytes(s.sizeBytes)}
                        </p>
                        {warnings.length > 0 && (
                          <ul className="mt-1 space-y-0.5">
                            {warnings.map((w, i) => (
                              <li key={i} className="text-xs text-amber-600 dark:text-amber-400">
                                ⚠ {w}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                    <Button variant="ghost" size="sm" aria-label={`Delete ${s.originalFilename}`} onClick={() => deleteSample(s.id)}>
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  </div>
                );
              })}
            </Card>
          )}

          <div className="flex justify-between">
            <Button variant="secondary" onClick={() => setStep(1)}>
              Back
            </Button>
            <Button disabled={samples.length === 0} onClick={() => setStep(3)}>
              Continue to consent
            </Button>
          </div>
        </div>
      )}

      {/* Step 3 — consent */}
      {step === 3 && (
        <Card className="p-6">
          <form onSubmit={submitConsent} className="flex flex-col gap-4">
            <div className="rounded-xl border border-signal-500/30 bg-signal-500/10 p-4 text-sm text-signal-800 dark:text-signal-300">
              <ShieldCheck className="mb-1 h-5 w-5" aria-hidden />
              You must confirm that you own this voice or have explicit authorization to use it. This declaration is
              stored with your account and a timestamp, and the name is screened for public-figure impersonation.
            </div>

            <Field label="Speaker’s name" htmlFor="consent-speaker" required>
              <Input id="consent-speaker" value={speakerName} onChange={(e) => setSpeakerName(e.target.value)} required />
            </Field>

            <Field label="Authorization type" htmlFor="auth-type" required>
              <Select id="auth-type" value={authType} onChange={(e) => setAuthType(e.target.value)}>
                {AUTHORIZATION_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {AUTHORIZATION_TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            </Field>

            <Field
              label="Consent declaration"
              htmlFor="declaration"
              required
              hint="Describe your authorization, e.g. “I am the speaker”, or “I hold written permission from the speaker, dated …”."
            >
              <Textarea
                id="declaration"
                value={declaration}
                onChange={(e) => setDeclaration(e.target.value)}
                minLength={10}
                maxLength={2000}
                required
                placeholder="I am the speaker and give myself permission to clone this voice for my own projects."
              />
            </Field>

            <div className="flex items-start gap-2">
              <input
                id="agreed"
                type="checkbox"
                checked={agreed}
                onChange={(e) => setAgreed(e.target.checked)}
                className="mt-1 h-4 w-4 rounded border-ink-300 text-signal-600 focus:ring-signal-500 dark:border-ink-600 dark:text-signal-400"
              />
              <label htmlFor="agreed" className="text-sm leading-relaxed text-ink-600 dark:text-paper-300">
                I confirm that I am the speaker, or that I have explicit written authorization from the speaker (or
                another lawful basis), to clone this voice. I understand generated audio is AI-created, will be labeled
                as such, and must not be used for impersonation, fraud, or deception.
              </label>
            </div>

            {consentError && (
              <p role="alert" className="rounded-lg bg-rec-50 px-3 py-2 text-sm text-rec-700 dark:bg-rec-900/40 dark:text-rec-300">
                {consentError}
              </p>
            )}

            <div className="flex justify-between">
              <Button variant="secondary" type="button" onClick={() => setStep(2)} disabled={submittingConsent}>
                Back
              </Button>
              <Button type="submit" loading={submittingConsent}>
                Confirm consent
              </Button>
            </div>
          </form>
        </Card>
      )}

      {/* Done */}
      {step === 'done' && (
        <Card className="flex flex-col items-center gap-4 p-10 text-center">
          <CheckCircle2 className="h-12 w-12 text-meter-500" aria-hidden />
          <h2 className="font-display text-xl font-bold tracking-tight">Voice profile ready</h2>
          <p className="max-w-md text-sm text-ink-500 dark:text-paper-400">
            Your samples are validated and your consent declaration is recorded. Once the provider confirms the voice is
            ready, you can start generating speech.
          </p>
          <div className="flex gap-3">
            {profileId && (
              <Link href={`/voices/${profileId}`}>
                <Button variant="secondary">View profile</Button>
              </Link>
            )}
            <Link href="/studio">
              <Button>Go to studio</Button>
            </Link>
          </div>
        </Card>
      )}
    </div>
  );
}
