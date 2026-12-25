import { DELIVERY_STYLE_LABELS, PAUSE_PROFILE_LABELS } from '@/lib/delivery';
import { Badge } from '@/components/ui';

/** Delivery controls recorded on a SpeechGeneration row (legacy F5-era
 *  delivery set; null means the provider default was used or the provider
 *  doesn't support it).
 *  `speed`/`stability` are always recorded — they are not part of the
 *  optional delivery set shown as badges. */
export interface DeliveryRecord {
  style?: string | null;
  speed?: number | null;
  stability?: number | null;
  cfgStrength?: number | null;
  seed?: number | null;
  fixDuration?: number | null;
  targetRms?: number | null;
  crossFadeDuration?: number | null;
  removeSilence?: boolean | null;
  swaySamplingCoef?: number | null;
  odeMethod?: string | null;
  pauseProfile?: string | null;
  pitchSemitones?: number | null;
}

const styleLabel = (name: string) => DELIVERY_STYLE_LABELS[name as keyof typeof DELIVERY_STYLE_LABELS] ?? name;
const pauseLabel = (profile: string) => PAUSE_PROFILE_LABELS[profile as keyof typeof PAUSE_PROFILE_LABELS] ?? profile;
const signed = (n: number) => `${n > 0 ? '+' : ''}${n}`;

/** True when any optional delivery control was actually set — used to decide
 *  whether to show a delivery summary line at all. */
export function hasDeliverySettings(g: DeliveryRecord): boolean {
  return (
    !!g.style ||
    g.cfgStrength != null ||
    (g.speed != null && g.speed !== 1) ||
    g.targetRms != null ||
    (!!g.pauseProfile && g.pauseProfile !== 'none') ||
    (g.pitchSemitones != null && g.pitchSemitones !== 0) ||
    g.removeSilence === true
  );
}

/** Compact inline badges: "0.92× · pauses: Natural · pitch +2 st". Returns
 *  null when no delivery setting differs from the defaults. */
export function DeliveryBadges({ g }: { g: DeliveryRecord }) {
  if (!hasDeliverySettings(g)) return null;
  const chips: string[] = [];
  if (g.style) chips.push(`style: ${styleLabel(g.style)}`);
  if (g.speed != null && g.speed !== 1) chips.push(`${g.speed.toFixed(2)}×`);
  if (g.cfgStrength != null) chips.push(`fidelity ${g.cfgStrength}`);
  if (g.targetRms != null) chips.push(`loudness ${g.targetRms}`);
  if (g.pauseProfile && g.pauseProfile !== 'none') chips.push(`pauses: ${pauseLabel(g.pauseProfile)}`);
  if (g.pitchSemitones != null && g.pitchSemitones !== 0) chips.push(`pitch ${signed(g.pitchSemitones)} st`);
  if (g.removeSilence === true) chips.push('no silence');
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {chips.map((chip) => (
        <Badge key={chip} tone="gray" className="normal-case">
          {chip}
        </Badge>
      ))}
    </span>
  );
}

/** Full label/value rows for the generation detail view — includes the
 *  advanced controls the compact badges omit. Values are human-readable; the
 *  caller renders the <dl>. */
export function deliverySummaryRows(g: DeliveryRecord): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  if (g.style) rows.push(['Style', styleLabel(g.style)]);
  if (g.speed != null) rows.push(['Speed', `${g.speed.toFixed(2)}×`]);
  if (g.cfgStrength != null) rows.push(['Style Fidelity', String(g.cfgStrength)]);
  if (g.seed != null) rows.push(['Seed', String(g.seed)]);
  if (g.fixDuration != null) rows.push(['Exact Duration', `${g.fixDuration}s`]);
  if (g.targetRms != null) rows.push(['Loudness', String(g.targetRms)]);
  if (g.crossFadeDuration != null) rows.push(['Cross-Fade', `${g.crossFadeDuration}s`]);
  if (g.removeSilence === true) rows.push(['Remove Silence', 'Yes']);
  if (g.swaySamplingCoef != null) rows.push(['Sway Sampling', String(g.swaySamplingCoef)]);
  if (g.odeMethod != null) rows.push(['ODE Method', g.odeMethod]);
  if (g.pauseProfile && g.pauseProfile !== 'none') rows.push(['Pauses', pauseLabel(g.pauseProfile)]);
  if (g.pitchSemitones != null && g.pitchSemitones !== 0) rows.push(['Pitch', `${signed(g.pitchSemitones)} st`]);
  return rows;
}
