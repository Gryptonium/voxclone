/**
 * Pocket vs Chatterbox A/B comparison.
 *
 * Generates the SAME texts with the SAME reference voice through both local
 * servers and records real timings. Output WAVs land in ab-compare/ so the
 * user can listen and judge quality themselves.
 *
 * Usage: node scripts/ab-compare.mjs <referenceWavPath>
 */
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const POCKET = 'http://127.0.0.1:8010';
const CHATTERBOX = 'http://127.0.0.1:8001';
const REF = process.argv[2] ?? 'storage/users/2637b9a0-a93c-4e9d-bd9e-c96b4acf40c8/voices/6aa1c246-fcc5-45e1-8e86-e6d453190b10/samples/55014065-ab46-4e63-92fc-cc191a3b821f.wav';
const OUT_DIR = 'ab-compare';

const TEXTS = {
  '1-short-sentence': 'Artificial intelligence is changing the way cybersecurity professionals analyze and respond to threats.',
  '2-educational-paragraph':
    'Security operations centers monitor alerts around the clock. Analysts triage each event, decide whether it represents a genuine threat, and coordinate a response. ' +
    'The most effective teams combine automation with human judgment, because no single tool can understand the full context of an attack. Understanding these defenses is the first step toward building a resilient security posture.',
  '3-course-narration':
    'In this lecture we explore the modern threat landscape in depth. Ransomware has evolved from a nuisance into a structured criminal industry, with affiliates, initial access brokers, and data leak sites forming a complete supply chain. ' +
    'Phishing remains the most common initial infection vector, and as language models improve, the distinguishing signs of a fraudulent message become harder to spot. ' +
    'Defenders respond in layers. Endpoint detection systems hunt for anomalous behavior, network monitoring surfaces command-and-control traffic, and identity providers flag impossible travel. ' +
    'No single control is sufficient. Defense in depth, regular backups, and rehearsed incident response remain the foundation of resilience.',
};

async function up(base) {
  try {
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(4000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function registerPocketVoice(name) {
  const wav = await readFile(REF);
  const form = new FormData();
  form.append('name', name);
  form.append('files', new Blob([wav], { type: 'audio/wav' }), 'reference.wav');
  const t0 = performance.now();
  const res = await fetch(`${POCKET}/voices`, { method: 'POST', body: form });
  const json = await res.json();
  if (!json.voice_id) throw new Error(`Pocket voice registration failed: ${JSON.stringify(json)}`);
  return { voiceId: json.voice_id, conditionSeconds: (performance.now() - t0) / 1000 };
}

async function registerChatterboxVoice(name) {
  const wav = await readFile(REF);
  const form = new FormData();
  form.append('name', name);
  form.append('files', new Blob([wav], { type: 'audio/wav' }), 'reference.wav');
  const t0 = performance.now();
  const res = await fetch(`${CHATTERBOX}/voices`, { method: 'POST', body: form });
  const json = await res.json();
  if (!json.voice_id) throw new Error(`Chatterbox voice registration failed: ${JSON.stringify(json)}`);
  return { voiceId: json.voice_id, conditionSeconds: (performance.now() - t0) / 1000 };
}

async function generatePocket(voiceId, text) {
  const t0 = performance.now();
  const form = new FormData();
  form.append('input', text);
  form.append('voice', voiceId);
  form.append('response_format', 'wav');
  const res = await fetch(`${POCKET}/v1/audio/speech`, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`Pocket generation failed: ${res.status} ${await res.text()}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { wav: buf, seconds: (performance.now() - t0) / 1000, genSeconds: Number(res.headers.get('x-generation-seconds') ?? '0') };
}

async function generateChatterbox(voiceId, text) {
  const t0 = performance.now();
  // Chatterbox server takes JSON (OpenAI-style); Pocket takes multipart form.
  const res = await fetch(`${CHATTERBOX}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'chatterbox', input: text, voice: voiceId, response_format: 'wav' }),
  });
  if (!res.ok) throw new Error(`Chatterbox generation failed: ${res.status} ${await res.text()}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { wav: buf, seconds: (performance.now() - t0) / 1000, genSeconds: Number(res.headers.get('x-generation-seconds') ?? '0') };
}

// Minimal RIFF parser for duration (PCM WAV).
function wavDuration(buf) {
  let offset = 12, byteRate = 0, dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('latin1', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') byteRate = buf.readUInt32LE(offset + 16);
    if (id === 'data') dataSize = size;
    offset += 8 + size + (size % 2);
  }
  return byteRate ? dataSize / byteRate : 0;
}

await mkdir(OUT_DIR, { recursive: true });
const refHash = createHash('sha256').update(await readFile(REF)).digest('hex').slice(0, 8);
const report = { reference: REF, refHash, engines: {}, comparisons: [] };

const pocketUp = await up(POCKET);
const chatterboxUp = await up(CHATTERBOX);
console.log(`pocket=${pocketUp} chatterbox=${chatterboxUp}`);
if (!pocketUp && !chatterboxUp) {
  console.error('Neither engine is running. Start pocket server (8010) and chatterbox server (8001).');
  process.exit(1);
}

let pocketVoice = null;
let chatterboxVoice = null;
if (pocketUp) {
  pocketVoice = await registerPocketVoice(`ab-${refHash}`);
  console.log(`pocket voice: ${pocketVoice.voiceId} (condition ${pocketVoice.conditionSeconds.toFixed(1)}s)`);
}
if (chatterboxUp) {
  chatterboxVoice = await registerChatterboxVoice(`ab-${refHash}`);
  console.log(`chatterbox voice: ${chatterboxVoice.voiceId} (condition ${chatterboxVoice.conditionSeconds.toFixed(1)}s)`);
}

for (const [name, text] of Object.entries(TEXTS)) {
  const row = { text: name, words: text.split(/\s+/).length };
  if (pocketVoice) {
    try {
      const r = await generatePocket(pocketVoice.voiceId, text);
      const file = `${OUT_DIR}/${name}-pocket.wav`;
      await writeFile(file, r.wav);
      row.pocket = { file, wallSeconds: +r.seconds.toFixed(1), genSeconds: +r.genSeconds.toFixed(1), audioSeconds: +wavDuration(r.wav).toFixed(1), bytes: r.wav.length };
    } catch (e) {
      row.pocket = { error: String(e).slice(0, 160) };
    }
  }
  if (chatterboxVoice) {
    try {
      const r = await generateChatterbox(chatterboxVoice.voiceId, text);
      const file = `${OUT_DIR}/${name}-chatterbox.wav`;
      await writeFile(file, r.wav);
      row.chatterbox = { file, wallSeconds: +r.seconds.toFixed(1), genSeconds: +r.genSeconds.toFixed(1), audioSeconds: +wavDuration(r.wav).toFixed(1), bytes: r.wav.length };
    } catch (e) {
      row.chatterbox = { error: String(e).slice(0, 160) };
    }
  }
  report.comparisons.push(row);
  console.log(JSON.stringify(row));
}

await writeFile(`${OUT_DIR}/report.json`, JSON.stringify(report, null, 2));
console.log(`\nWAVs in ${OUT_DIR}/ — listen and judge voice similarity and quality yourself.`);
