import Link from 'next/link';
import {
  AudioLines,
  CheckCircle2,
  FileAudio,
  HeartHandshake,
  Mic2,
  ShieldCheck,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { SiteNav } from '@/components/site-nav';
import { DisclosureBanner } from '@/components/disclosure-banner';
import { Button } from '@/components/ui';
import { Waveform } from '@/components/waveform';
import { Reveal } from '@/components/reveal';

const STEPS = [
  {
    icon: FileAudio,
    title: 'Create a voice profile',
    text: 'Name your profile and tell us whose voice it is. Public-figure or unrelated-person names are blocked.',
  },
  {
    icon: Mic2,
    title: 'Upload or record samples',
    text: 'Add several minutes of clear speech recorded in a quiet environment. Files are validated and normalized server-side.',
  },
  {
    icon: HeartHandshake,
    title: 'Confirm consent',
    text: 'Declare that you are the speaker or hold explicit authorization. We store the timestamp, your declaration, and the authorization type.',
  },
  {
    icon: AudioLines,
    title: 'Generate speech',
    text: 'Type text and render it in the approved voice. Every file is labeled AI-created and optionally carries an audible disclosure.',
  },
];

const FEATURES = [
  { icon: ShieldCheck, title: 'Consent-first by design', text: 'No anonymous cloning. Every voice requires an ownership or authorization declaration tied to your account.' },
  { icon: Sparkles, title: 'Clear AI labeling', text: 'A persistent disclosure, metadata tags, and an optional audible disclosure make generated audio unmistakably synthetic.' },
  { icon: Volume2, title: 'Pluggable providers', text: 'Run locally with the built-in mock provider, or plug in a hosted or self-hosted cloning model behind one interface.' },
  { icon: CheckCircle2, title: 'Private by default', text: 'Ownership checks on every request, signed expiring URLs for audio, per-user storage, and full deletion of voice data.' },
];

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-paper-50 dark:bg-ink-950">
      <DisclosureBanner />
      <SiteNav />

      {/* Hero — the thesis: voice becomes a waveform you control */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-gradient-to-b from-signal-500/10 to-transparent"
        />
        <div className="relative mx-auto max-w-6xl px-4 pb-14 pt-16 text-center sm:pt-24">
          <p className="eyebrow mx-auto mb-5 flex w-fit items-center gap-2 rounded-full border border-signal-500/30 bg-signal-500/10 px-4 py-1.5 normal-case tracking-[0.14em]">
            <span className="rec-dot inline-block h-1.5 w-1.5 rounded-full bg-signal-500" aria-hidden />
            Consent-gated · AI-labeled · Open-source friendly
          </p>
          <h1 className="font-display mx-auto max-w-3xl text-4xl font-bold leading-[1.05] tracking-tight text-ink-900 sm:text-6xl dark:text-paper-50">
            Clone voices you own.{' '}
            <span className="text-signal-600 dark:text-signal-400">Never anyone else&apos;s.</span>
          </h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg text-ink-600 dark:text-paper-300">
            VoxClone Studio turns consented voice samples into synthetic speech. Upload or record your own voice — or a
            voice you have explicit written authorization to use — and generate clearly-labeled AI audio from text.
          </p>

          {/* Signature: live waveform reading like a studio monitor */}
          <div className="mx-auto mt-10 max-w-3xl rounded-xl border border-ink-200 bg-white/80 p-6 shadow-sm dark:border-ink-800 dark:bg-graphite-900/70">
            <div className="mb-3 flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.2em] text-ink-400 dark:text-paper-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="rec-dot inline-block h-1.5 w-1.5 rounded-full bg-rec-500" aria-hidden />
                Input monitor
              </span>
              <span className="hidden sm:inline">48 kHz · 16 bit · AI label embedded</span>
            </div>
            <Waveform seed="voxclone-hero-input" bars={56} className="h-14" />
          </div>

          <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
            <Link href="/register">
              <Button size="lg">Start with a free account</Button>
            </Link>
            <Link href="/login">
              <Button variant="secondary" size="lg">
                Log in
              </Button>
            </Link>
          </div>
          <p className="mt-6 font-mono text-xs uppercase tracking-[0.16em] text-ink-400 dark:text-paper-500">
            Requires account creation — there is no anonymous voice cloning.
          </p>
        </div>
      </section>

      {/* How it works — a real sequence, so 01–04 */}
      <section id="how-it-works" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-16">
        <Reveal>
          <p className="eyebrow text-center">Process</p>
          <h2 className="font-display mt-2 text-center text-3xl font-bold tracking-tight text-ink-900 dark:text-paper-50">
            Four steps to your first synthetic voice
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-center text-ink-600 dark:text-paper-300">
            All of them designed around consent — the recording, the declaration, and the labeling are built into the
            workflow, not bolted on.
          </p>
        </Reveal>
        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((step, i) => (
            <Reveal key={step.title} delay={i * 90} className="h-full">
              <div className="card relative flex h-full flex-col p-6">
                <span className="font-mono text-xs font-semibold tracking-[0.2em] text-signal-600 dark:text-signal-400">
                  0{i + 1}
                </span>
                <step.icon className="mt-4 h-8 w-8 text-ink-500 dark:text-paper-300" aria-hidden />
                <h3 className="mt-4 font-display text-lg font-semibold text-ink-900 dark:text-paper-50">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-600 dark:text-paper-300">{step.text}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* Safety — broadcast-style on-air notice */}
      <section id="safety" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-16">
        <Reveal delay={80}>
          <div className="card overflow-hidden border-ink-200 bg-white/80 dark:border-ink-800 dark:bg-graphite-900/70">
          <div className="border-b border-ink-200 bg-ink-950 px-6 py-3 dark:border-ink-800">
            <p className="flex items-center gap-2.5 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-paper-50">
              <span className="rec-dot inline-block h-2 w-2 rounded-full bg-rec-500" aria-hidden />
              Safety &amp; on-air disclosure
            </p>
          </div>
          <div className="flex flex-col gap-6 p-8 lg:flex-row lg:items-start">
            <div className="flex-1">
              <h2 className="font-display text-2xl font-bold tracking-tight text-ink-900 dark:text-paper-50">
                Built to prevent voice misuse
              </h2>
              <p className="mt-3 text-ink-700 dark:text-paper-200">
                Voice cloning technology is powerful — that&apos;s why VoxClone is intentionally restrictive. We do not
                provide tools for impersonation, fraud, or evading detection.
              </p>
              <ul className="mt-6 space-y-3">
                {[
                  'Explicit consent declaration required for every voice profile, stored with a timestamp.',
                  'Names that clearly reference public figures or unrelated private individuals are blocked.',
                  'Generated audio is always labeled AI-created; metadata is embedded in every file.',
                  'Optional audible disclosure plays at the start of generated audio.',
                  'Audit logging for profile creation, generation, download, and deletion.',
                  'Private audio served through signed, expiring, owner-only URLs.',
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2 text-sm text-ink-700 dark:text-paper-200">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-meter-500" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div className="w-full max-w-md rounded-xl border border-ink-200 bg-ink-950 p-6 lg:w-80 dark:border-ink-800">
              <p className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.2em] text-signal-400">
                <span className="rec-dot inline-block h-2 w-2 rounded-full bg-rec-500" aria-hidden />
                AI-generated audio
              </p>
              <p className="mt-4 text-sm leading-relaxed text-paper-300">
                Every file produced on VoxClone Studio is synthetic. We disclose this in the interface, embed it in file
                metadata, and never build features designed to evade voice authentication, fraud checks, moderation, or
                watermarking systems.
              </p>
              <Link
                href="/abuse"
                className="mt-5 inline-flex items-center gap-1.5 rounded-lg border border-signal-500/40 px-3 py-1.5 font-mono text-xs font-medium uppercase tracking-[0.14em] text-signal-400 transition hover:bg-signal-500/10"
              >
                Report suspected misuse →
              </Link>
            </div>
          </div>
          </div>
        </Reveal>
      </section>

      {/* Features */}
      <section id="features" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-16">
        <Reveal>
          <p className="eyebrow text-center">Console</p>
          <h2 className="font-display mt-2 text-center text-3xl font-bold tracking-tight text-ink-900 dark:text-paper-50">
            Engineered for the studio
          </h2>
        </Reveal>
        <div className="mt-10 grid gap-5 sm:grid-cols-2">
          {FEATURES.map((f, i) => (
            <Reveal key={f.title} delay={(i % 2) * 90} className="h-full">
              <div className="card flex h-full gap-4 p-6">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-ink-200 bg-ink-950 text-signal-400 dark:border-ink-700">
                  <f.icon className="h-5 w-5" aria-hidden />
                </span>
                <div>
                  <h3 className="font-display text-lg font-semibold text-ink-900 dark:text-paper-50">{f.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-ink-600 dark:text-paper-300">{f.text}</p>
                </div>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="mx-auto max-w-3xl scroll-mt-24 px-4 py-16">
        <Reveal>
          <p className="eyebrow text-center">FAQ</p>
          <h2 className="font-display mt-2 text-center text-3xl font-bold tracking-tight text-ink-900 dark:text-paper-50">
            Frequently asked questions
          </h2>
        </Reveal>
        <div className="mt-8 space-y-4">
          {[
            {
              q: 'Can I clone a celebrity voice?',
              a: 'No. Profile and speaker names that clearly reference public figures are blocked, and every profile requires a consent declaration. Impersonating public figures or unrelated private individuals is a violation of our terms.',
            },
            {
              q: 'Whose voice am I allowed to clone?',
              a: 'Your own voice, or a voice for which you hold explicit written authorization (or another lawful basis that you describe in your consent declaration). The declaration is stored with your account.',
            },
            {
              q: 'How is generated audio labeled?',
              a: 'The interface shows a persistent AI-disclosure. Generated files embed metadata marking them as synthetic, and an optional audible disclosure can be prepended to the audio itself.',
            },
            {
              q: 'Is my voice data private?',
              a: 'Yes. Audio is stored per-user, served only through signed expiring URLs, and never shared between accounts. Deleting a profile removes provider-side voice data and stored files.',
            },
          ].map((item, i) => (
            <Reveal key={item.q} delay={i * 60}>
              <details className="card group p-6">
                <summary className="cursor-pointer list-none font-display text-base font-semibold text-ink-900 marker:content-none dark:text-paper-50">
                  {item.q}
                </summary>
                <p className="mt-3 text-sm leading-relaxed text-ink-600 dark:text-paper-300">{item.a}</p>
              </details>
            </Reveal>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="mx-auto max-w-6xl px-4 py-16">
        <Reveal delay={80}>
        <div className="overflow-hidden rounded-xl border border-ink-800 bg-ink-950 p-10 text-center">
          <p className="eyebrow text-center text-signal-400">Ready when you are</p>
          <h2 className="font-display mx-auto mt-2 max-w-xl text-3xl font-bold tracking-tight text-paper-50">
            Ready to voice your own words?
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-paper-300">
            Create your account, record a few minutes of your voice, and generate clearly-labeled synthetic speech today.
          </p>
          <div className="mx-auto mt-8 h-8 max-w-2xl">
            <Waveform seed="voxclone-hero-cta" bars={40} className="h-8" barClassName="bg-signal-500/50 dark:bg-signal-400/40" />
          </div>
          <Link href="/register" className="mt-8 inline-block">
            <Button size="lg">Create free account</Button>
          </Link>
        </div>
        </Reveal>
      </section>

      <footer className="border-t py-10 text-center text-sm text-ink-500 dark:text-paper-500">
        <p>
          VoxClone Studio · Consent-based AI voice cloning · Generated audio is AI-created
        </p>
        <p className="mt-2">
          <Link href="/abuse" className="font-medium underline">
            Report abuse
          </Link>{' '}
          · <Link href="/login" className="font-medium underline">Log in</Link> ·{' '}
          <Link href="/register" className="font-medium underline">Register</Link>
        </p>
      </footer>
    </div>
  );
}
