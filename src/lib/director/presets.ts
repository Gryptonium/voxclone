/**
 * VoxClone Director — delivery presets.
 *
 * Each preset resolves to delivery controls that actually exist.
 * No unsupported features are exposed.
 */

import type { DirectorPreset } from './types';

export const DIRECTOR_PRESETS: DirectorPreset[] = [
  {
    id: 'professional-instructor',
    name: 'Professional Instructor',
    description: 'Clear, confident, educational tone. Ideal for course narration.',
    icon: '🎓',
    deliveryInstructions:
      'Professional instructor. Clear and confident. Moderate pace. Speak with authority but remain approachable. Emphasize key concepts.',
    defaults: { exaggeration: 0.5, cfgWeight: 0.5, speed: 0.95 },
  },
  {
    id: 'educational',
    name: 'Educational',
    description: 'Patient, clear, step-by-step explanation style.',
    icon: '📚',
    deliveryInstructions:
      'Educational narration. Patient and clear. Slightly slower pace for comprehension. Explain concepts thoroughly.',
    defaults: { exaggeration: 0.4, cfgWeight: 0.5, speed: 0.9 },
  },
  {
    id: 'conversational',
    name: 'Conversational',
    description: 'Natural, friendly, like talking to a colleague.',
    icon: '💬',
    deliveryInstructions:
      'Conversational tone. Natural and friendly. Moderate pace. Speak as if explaining to a colleague.',
    defaults: { exaggeration: 0.6, cfgWeight: 0.4, speed: 1.0 },
  },
  {
    id: 'documentary',
    name: 'Documentary',
    description: 'Authoritative narration with gravitas.',
    icon: '🎬',
    deliveryInstructions:
      'Documentary narration. Authoritative and measured. Slightly slower pace. Give weight to important statements.',
    defaults: { exaggeration: 0.45, cfgWeight: 0.6, speed: 0.88 },
  },
  {
    id: 'calm-explainer',
    name: 'Calm Explainer',
    description: 'Relaxed, gentle, easy to follow.',
    icon: '🧘',
    deliveryInstructions:
      'Calm and relaxed delivery. Gentle pace. Soothing tone. No urgency. Easy to follow.',
    defaults: { exaggeration: 0.3, cfgWeight: 0.5, speed: 0.88 },
  },
  {
    id: 'energetic-presenter',
    name: 'Energetic Presenter',
    description: 'Lively, engaging, high energy.',
    icon: '⚡',
    deliveryInstructions:
      'Energetic presenter. Lively and engaging. Slightly faster pace. High energy without being overwhelming.',
    defaults: { exaggeration: 0.75, cfgWeight: 0.4, speed: 1.08 },
  },
  {
    id: 'authoritative',
    name: 'Authoritative',
    description: 'Commanding, confident, expert voice.',
    icon: '🏛️',
    deliveryInstructions:
      'Authoritative delivery. Commanding and confident. Measured pace. Speak with expertise and conviction.',
    defaults: { exaggeration: 0.5, cfgWeight: 0.6, speed: 0.92 },
  },
  {
    id: 'storytelling',
    name: 'Storytelling',
    description: 'Expressive narrative with emotional range.',
    icon: '📖',
    deliveryInstructions:
      'Storytelling narration. Expressive and engaging. Vary pace for dramatic effect. Use pauses for emphasis.',
    defaults: { exaggeration: 0.7, cfgWeight: 0.45, speed: 0.95 },
  },
  {
    id: 'custom',
    name: 'Custom',
    description: 'Write your own delivery instructions.',
    icon: '✏️',
    deliveryInstructions: '',
    defaults: { exaggeration: 0.5, cfgWeight: 0.5, speed: 1.0 },
  },
];

export function getPresetById(id: string): DirectorPreset | undefined {
  return DIRECTOR_PRESETS.find((p) => p.id === id);
}
