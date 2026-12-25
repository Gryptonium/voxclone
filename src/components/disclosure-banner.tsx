/**
 * Persistent, always-visible disclosure that generated audio is AI-created.
 * Rendered on the landing page and inside the authenticated app shell.
 *
 * Styled as a broadcast lower-third — the same visual vernacular TV and radio
 * use for on-air notices — with a blinking REC dot so the AI-labeling reads as
 * an official, always-on disclosure rather than a passive caption.
 */
export function DisclosureBanner() {
  return (
    <div
      role="note"
      className="border-b border-ink-200 bg-ink-950 px-4 py-2 text-center text-xs text-paper-200 dark:border-ink-800"
    >
      <span className="inline-flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-mono font-semibold uppercase tracking-[0.18em] text-signal-400">
          <span className="rec-dot inline-block h-2 w-2 rounded-full bg-rec-500" aria-hidden />
          AI-generated
        </span>
        <span className="text-paper-300">
          All audio produced on VoxClone Studio is <strong className="font-semibold text-paper-50">synthetic and labeled as such</strong>.
          Voice cloning is only permitted for voices you own or have explicit authorization to use.
        </span>
      </span>
    </div>
  );
}
