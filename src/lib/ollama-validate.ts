import type { ResolvedDelivery } from './delivery';

/** Allowed output keys — the LLM may not invent settings the target engine cannot honor. */
export const ALLOWED_KEYS = new Set([
  'style',
  'speed',
  'cfg_strength',
  'target_rms',
  'pause_profile',
  'remove_silence',
  'pitch_semitones',
]);

const KNOWN_STYLES = [
  'professional',
  'calm',
  'energetic',
  'educational',
  'documentary',
  'conversational',
  'authoritative',
];
const KNOWN_PAUSE_PROFILES = ['none', 'short', 'natural', 'long'];

/**
 * Strict validation of the LLM's output — never trust the model blindly.
 * Accepts only known keys with values drawn from the engine's real capability
 * set; verbose values ("professional instructor") are normalized to their
 * known style, and anything unknown is rejected so the caller falls back to
 * the keyword resolver.
 */
export function validateOllamaOutput(raw: Record<string, unknown>): ResolvedDelivery | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const badKey = Object.keys(raw).find((k) => !ALLOWED_KEYS.has(k));
  if (badKey) return null;

  const out: ResolvedDelivery = { matched: [], unmatched: [], source: 'keyword' };
  if (raw.style !== undefined) {
    const styleValue = raw.style;
    if (typeof styleValue !== 'string') return null;
    const match = KNOWN_STYLES.find((s) => styleValue.toLowerCase().includes(s));
    if (!match) return null;
    out.style = match as ResolvedDelivery['style'];
    out.matched.push(`style: ${match}`);
  }
  if (raw.speed !== undefined) {
    if (typeof raw.speed !== 'number' || !Number.isFinite(raw.speed) || raw.speed < 0.3 || raw.speed > 2.0) return null;
    out.speed = Math.round(raw.speed * 100) / 100;
    out.matched.push(`speed: ${out.speed.toFixed(2)}×`);
  }
  if (raw.cfg_strength !== undefined) {
    if (typeof raw.cfg_strength !== 'number' || raw.cfg_strength < 0 || raw.cfg_strength > 5) return null;
    out.cfgStrength = raw.cfg_strength;
    out.matched.push(`style fidelity: ${raw.cfg_strength}`);
  }
  if (raw.target_rms !== undefined) {
    if (typeof raw.target_rms !== 'number' || raw.target_rms < 0.01 || raw.target_rms > 0.3) return null;
    out.targetRms = raw.target_rms;
  }
  if (raw.pause_profile !== undefined) {
    const profileValue = raw.pause_profile;
    if (typeof profileValue !== 'string') return null;
    const profile = KNOWN_PAUSE_PROFILES.find((p) => profileValue.toLowerCase().includes(p));
    if (!profile) return null;
    out.pauseProfile = profile as ResolvedDelivery['pauseProfile'];
    out.matched.push(`pauses: ${profile}`);
  }
  if (raw.remove_silence !== undefined) {
    if (typeof raw.remove_silence !== 'boolean') return null;
    out.removeSilence = raw.remove_silence;
  }
  if (raw.pitch_semitones !== undefined) {
    if (typeof raw.pitch_semitones !== 'number' || !Number.isInteger(raw.pitch_semitones) || Math.abs(raw.pitch_semitones) > 12) {
      return null;
    }
    out.pitchSemitones = raw.pitch_semitones;
    out.matched.push(`pitch: ${raw.pitch_semitones > 0 ? '+' : ''}${raw.pitch_semitones} semitones`);
  }
  if (out.matched.length === 0) return null;
  return out;
}
