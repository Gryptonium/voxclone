# Responsible-use policy

VoxClone Studio is built for **consented voice cloning only**. Operating this software means accepting and enforcing the following policy.

## Allowed use

- Cloning **your own voice**.
- Cloning a voice for which you hold **explicit written authorization** from the speaker (or another lawful basis you describe in the consent declaration), e.g. voice actors, narrators, or organizational rights holders.
- Using generated audio where the synthetic origin is **disclosed** and where disclosure does not defeat the purpose of deception.

## Prohibited use

- Impersonating public figures, celebrities, politicians, or unrelated private individuals.
- Cloning a voice without the speaker’s authorization.
- Using generated audio to deceive, defraud, impersonate, bypass voice authentication or verification systems, evade moderation or detection, or create deepfakes intended to mislead.
- Distributing generated audio as if it were a genuine recording of the speaker.

## What the platform does to enforce this

1. Requires an authenticated account — no anonymous cloning.
2. Requires a stored consent declaration per voice profile (authorization type + declaration + timestamp).
3. Screens profile/speaker names against a blocklist of public figures and deceptive phrases.
4. Labels every generation as AI-created: UI banner, file metadata, response headers, optional audible disclosure.
5. Logs an audit trail and provides an abuse-reporting endpoint.
6. Permanently removes voice data (including provider-side) on profile/account deletion.

## Operating guidance

- Extend `VOCLONE_BLOCKED_NAMES` with names relevant to your region/audience.
- Review abuse reports regularly; consider provider-side moderation and human review for public deployments.
- Keep `VOCLONE_REQUIRE_AUDIBLE_DISCLOSURE=true` if your deployment must guarantee audible disclosure.
- Do not remove, weaken, or hide the AI-generation disclosure features; doing so violates the intended design of this software.

## Reporting

Users can report suspected misuse at `/abuse` (anonymous reports allowed by default). Operators should act on reports consistent with this policy.
