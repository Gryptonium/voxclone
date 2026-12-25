import 'server-only';
import { z } from 'zod';
import { AUTHORIZATION_TYPES } from './constants';

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters.')
  .max(128)
  .regex(/[a-zA-Z]/, 'Password must contain a letter.')
  .regex(/[0-9]/, 'Password must contain a number.');

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name is required.').max(80),
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  password: passwordSchema,
  terms: z.literal(true, { invalid_type_error: 'You must accept the terms to continue.' }),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254),
  password: z.string().min(1, 'Password is required.').max(128),
});

export const createVoiceSchema = z.object({
  name: z.string().trim().min(2, 'Profile name is required.').max(80),
  speakerName: z.string().trim().min(2, 'Speaker name is required.').max(80),
  description: z.string().trim().max(500).optional().or(z.literal('')),
  language: z.string().default('en-US'),
});

export const consentSchema = z.object({
  speakerName: z.string().trim().min(2, 'Speaker name is required.').max(80),
  authorizationType: z.enum(AUTHORIZATION_TYPES),
  declaration: z.string().trim().min(10, 'Please describe your authorization (at least 10 characters).').max(2000),
  agreed: z.literal(true, { invalid_type_error: 'You must confirm the consent statement.' }),
});

const styleNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Style must be a lowercase name like "professional" or "calm".');

export const generateSchema = z.object({
  voiceProfileId: z.string().uuid(),
  text: z.string().min(1, 'Text is required.').max(5000),
  language: z.string().min(2).max(20).default('en-US'),
  speed: z.number().min(0.3, 'Speed must be between 0.3 and 2.0.').max(2).default(1),
  stability: z.number().min(0).max(1).default(0.5),
  outputFormat: z.enum(['wav', 'mp3']).default('wav'),
  includeAudibleDisclosure: z.boolean().optional(),
  // Quality/speed tradeoff; step-based engines map it to diffusion steps.
  quality: z.enum(['fast', 'balanced', 'high']).optional(),
  // --- Engine selection ---
  // Pocket TTS is the sole voice engine. Legacy 'chatterbox'/'obi' values are
  // rejected (400) rather than silently rerouted — no hidden path may select
  // a removed engine.
  engine: z.enum(['pocket']).optional(),
  // Generation intent: 'preview' = fast Pocket draft (Pocket forced
  // server-side), 'final' = the selected engine. Default: final.
  mode: z.enum(['preview', 'final']).default('final'),
  // --- Real delivery controls (all optional) ---
  style: styleNameSchema.optional(),
  cfgStrength: z.number().min(0, 'Style fidelity must be between 0 and 5.').max(5).optional(),
  seed: z.number().int('Seed must be an integer.').min(-1, 'Seed must be -1 (random) or a non-negative integer.').optional(),
  fixDuration: z.number().positive('Exact duration must be a positive number of seconds.').max(120).optional(),
  targetRms: z.number().min(0.01).max(0.3).optional(),
  crossFadeDuration: z.number().min(0, 'Cross-fade must be between 0 and 1 seconds.').max(1).optional(),
  removeSilence: z.boolean().optional(),
  swaySamplingCoef: z.number().min(-1).max(1).optional(),
  odeMethod: z.enum(['euler', 'midpoint', 'rk4']).optional(),
  pauseProfile: z.enum(['none', 'short', 'natural', 'long']).optional(),
  pitchSemitones: z.number().min(-12).max(12).optional(),
  // --- Legacy delivery fields (historical data compatibility) ---
  exaggeration: z.number().min(0, 'Exaggeration must be between 0 and 1.').max(1).optional(),
  cfgWeight: z.number().min(0, 'CFG weight must be between 0 and 1.').max(1).optional(),
  // Natural-language delivery instructions, resolved server-side (see
  // src/lib/delivery.ts + /api/delivery/resolve).
  deliveryInstructions: z.string().max(2000).optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(128),
  newPassword: passwordSchema,
});

export const updateAccountSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
});

// Per-user pronunciation override: a word the TTS model garbles, mapped to a
// pronunciation-friendly spelling ("nvidia" → "en-vee-dee-uh"). The word key
// is lowercased for storage — dictionary matching is case-insensitive.
export const pronunciationOverrideSchema = z.object({
  word: z
    .string()
    .trim()
    .min(1, 'Word is required.')
    .max(60)
    .regex(/^[A-Za-z0-9 .'’-]+$/, 'Word may contain letters, digits, spaces, apostrophes, hyphens, and dots.')
    .transform((w) => w.toLowerCase()),
  replacement: z.string().trim().min(1, 'Replacement is required.').max(80, 'Replacement is too long.'),
});

export const abuseSchema = z.object({
  reason: z.enum(['impersonation', 'unauthorized_use', 'misleading_content', 'other']),
  voiceProfileId: z.string().uuid().optional(),
  details: z.string().trim().max(2000).optional().or(z.literal('')),
  email: z.string().trim().toLowerCase().email().max(254).optional().or(z.literal('')),
});
