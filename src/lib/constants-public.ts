// Client-safe copies of consent constants (no server-only import) so the UI
// wizard can render labels without pulling in server modules.
export const AUTHORIZATION_TYPES = ['SELF', 'EXPLICIT_AUTHORIZATION', 'ORGANIZATIONAL', 'OTHER'] as const;

export const AUTHORIZATION_TYPE_LABELS: Record<(typeof AUTHORIZATION_TYPES)[number], string> = {
  SELF: "It's my own voice",
  EXPLICIT_AUTHORIZATION: 'I have explicit written authorization from the speaker',
  ORGANIZATIONAL: 'The speaker consents on behalf of an organization I represent',
  OTHER: 'Another lawful basis (described in my declaration)',
};
