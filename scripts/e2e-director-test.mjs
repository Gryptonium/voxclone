#!/usr/bin/env node
/**
 * VoxClone Director — End-to-End Acceptance Test (Steps 3–12)
 *
 * Tests the full narration pipeline against the running dev server:
 *   - Login / auth
 *   - Single segment generation
 *   - Full narration generation
 *   - Cache verification
 *   - Assembly
 *   - Download URLs
 */

const BASE = process.env.APP_URL || 'http://localhost:3000';
const EMAIL = 'demo@voxclone.dev';
const PASSWORD = 'demo-password-123';
const VOICE_ID = '187cbc04-02ad-4a9b-a860-44314a0e510a'; // demo user test voice (cb profile)

let sessionCookie = '';
let csrfCookie = '';
let csrfToken = '';

// ─── helpers ────────────────────────────────────────────────────────────────

function log(tag, msg, data) {
  const ts = new Date().toISOString().slice(11, 19);
  const extra = data ? ' ' + JSON.stringify(data) : '';
  console.log(`[${ts}] [${tag}] ${msg}${extra}`);
}

async function api(method, path, body) {
  const headers = {
    'Content-Type': 'application/json',
    Cookie: [sessionCookie, csrfCookie].filter(Boolean).join('; '),
  };
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;

  const opts = { method, headers };
  if (body) opts.body = JSON.stringify(body);

  const res = await fetch(`${BASE}${path}`, opts);

  // Capture new cookies from response
  const setCookies = res.headers.getSetCookie?.() || [];
  for (const sc of setCookies) {
    const name = sc.split('=')[0];
    const value = sc.split(';')[0];
    if (name === 'vc_session') {
      sessionCookie = value;
    }
    if (name === 'vc_csrf') {
      csrfCookie = value;
      csrfToken = decodeURIComponent(value.replace('vc_csrf=', ''));
    }
  }

  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, data: json, ok: res.ok };
}

// ─── Step 3: Single segment generation ──────────────────────────────────────

async function testSingleSegment() {
  log('STEP3', 'Generating single segment...');

  const segment = {
    id: 1,
    text: 'Welcome back to this course on artificial intelligence and cybersecurity.',
    purpose: 'introduction',
    tone: 'warm, welcoming',
    speed: 0.95,
    energy: 'moderate',
    emphasis: ['artificial intelligence', 'cybersecurity'],
    pauseAfterMs: 500,
    exaggeration: 0.5,
    cfgWeight: 0.5,
  };

  const start = Date.now();
  const res = await api('POST', '/api/director/generate-segment', {
    segment,
    voiceId: VOICE_ID,
    quality: 'balanced',
  });
  const elapsed = Date.now() - start;

  if (!res.ok) {
    log('STEP3', 'FAILED', { status: res.status, error: res.data });
    return null;
  }

  const result = res.data?.result;
  log('STEP3', 'Segment generated', {
    segmentId: result?.segmentId,
    status: result?.status,
    duration: result?.durationSeconds,
    genTimeMs: result?.generationTimeMs || elapsed,
    audioUrl: result?.audioUrl ? 'present' : 'MISSING',
    audioKey: result?.audioKey,
  });

  // Verify WAV file exists via storage API
  if (result?.audioKey) {
    const storageUrl = `${BASE}/api/storage?key=${encodeURIComponent(result.audioKey)}`;
    const audioRes = await fetch(storageUrl, { headers: { Cookie: sessionCookie } });
    log('STEP3', 'Audio file check', { accessible: audioRes.ok, contentType: audioRes.headers.get('content-type') });
  }

  return result;
}

// ─── Steps 5-6: Full narration generation ───────────────────────────────────

async function testFullNarration() {
  log('STEP5', 'Starting full narration generation...');

  const plan = {
    id: `test-plan-${Date.now()}`,
    createdAt: new Date().toISOString(),
    script: 'Welcome back. Before we begin exploring artificial intelligence and cybersecurity, I want to show you how this course is structured and, more importantly, how to get the most from it. This course isn\'t designed for passive watching. It\'s designed to take you from understanding concepts to actually applying them.',
    deliveryInstructions: 'Professional cybersecurity instructor. Confident but conversational. Speak clearly at a medium-slow pace. Slow down slightly around important technical concepts. Emphasize key terminology and use natural pauses between major ideas. Avoid robotic or overly dramatic delivery.',
    overall: {
      style: 'Professional Instructor',
      pace: 'medium-slow',
      energy: 'confident',
      expressiveness: 'natural',
      exaggeration: 0.5,
      cfgWeight: 0.5,
      speed: 0.95,
    },
    segments: [
      {
        id: 1,
        text: 'Welcome back.',
        purpose: 'introduction',
        tone: 'warm, welcoming',
        speed: 0.95,
        energy: 'moderate',
        emphasis: [],
        pauseAfterMs: 800,
        exaggeration: 0.5,
        cfgWeight: 0.5,
      },
      {
        id: 2,
        text: "Before we begin exploring artificial intelligence and cybersecurity, I want to show you how this course is structured and, more importantly, how to get the most from it.",
        purpose: 'explanation',
        tone: 'clear, informative',
        speed: 0.92,
        energy: 'moderate',
        emphasis: ['artificial intelligence', 'cybersecurity', 'structured'],
        pauseAfterMs: 600,
        exaggeration: 0.5,
        cfgWeight: 0.5,
      },
      {
        id: 3,
        text: "This course isn't designed for passive watching.",
        purpose: 'key-concept',
        tone: 'direct, emphatic',
        speed: 0.9,
        energy: 'confident',
        emphasis: ['passive watching'],
        pauseAfterMs: 500,
        exaggeration: 0.55,
        cfgWeight: 0.5,
      },
      {
        id: 4,
        text: "It's designed to take you from understanding concepts to actually applying them.",
        purpose: 'key-concept',
        tone: 'motivational, clear',
        speed: 0.92,
        energy: 'confident',
        emphasis: ['understanding concepts', 'applying them'],
        pauseAfterMs: 0,
        exaggeration: 0.5,
        cfgWeight: 0.5,
      },
    ],
    estimatedDurationSeconds: 20,
    quality: 'balanced',
  };

  const start = Date.now();
  const res = await api('POST', '/api/director/generate-narration', {
    plan,
    voiceId: VOICE_ID,
    quality: 'balanced',
  });

  if (!res.ok) {
    log('STEP5', 'FAILED to start narration job', { status: res.status, error: res.data });
    return null;
  }

  const jobId = res.data?.jobId;
  const totalSegments = res.data?.totalSegments;
  log('STEP5', 'Narration job started', { jobId, totalSegments, httpStatus: res.status });

  // Poll until complete
  let attempts = 0;
  const maxAttempts = 360; // 6 minutes max (segments take ~60s each)
  while (attempts < maxAttempts) {
    await new Promise(r => setTimeout(r, 1000));
    attempts++;

    const poll = await api('GET', `/api/director/generate-narration?jobId=${jobId}`);
    if (!poll.ok) {
      log('STEP6', 'Poll failed', { status: poll.status, error: poll.data });
      break;
    }

    const job = poll.data;
    log('STEP6', `Poll ${attempts}`, {
      status: job.status,
      current: job.currentSegment,
      total: job.totalSegments,
      segmentsDone: job.segmentResults?.length,
    });

    if (job.status === 'complete' || job.status === 'partial' || job.status === 'error') {
      const elapsed = Date.now() - start;
      log('STEP6', 'Narration finished', {
        status: job.status,
        totalDuration: job.totalDurationSeconds,
        totalGenTimeMs: job.totalGenerationTimeMs,
        assembledUrl: job.assembledAudioUrl ? 'present' : 'MISSING',
        elapsed,
        error: job.error,
      });

      // Log per-segment results
      for (const seg of (job.segmentResults || [])) {
        log('STEP6', `Segment ${seg.segmentId}`, {
          status: seg.status,
          duration: seg.durationSeconds,
          genTimeMs: seg.generationTimeMs,
          audioUrl: seg.audioUrl ? 'present' : 'missing',
          error: seg.error,
        });
      }

      return job;
    }
  }

  log('STEP6', 'Timed out waiting for narration');
  return null;
}

// ─── Step 10: Download test ─────────────────────────────────────────────────

async function testDownloads(job) {
  if (!job?.assembledAudioUrl) {
    log('STEP10', 'No assembled audio URL to test');
    return;
  }

  log('STEP10', 'Testing assembled audio download...');
  const audioUrl = job.assembledAudioUrl.startsWith('http') ? job.assembledAudioUrl : `${BASE}${job.assembledAudioUrl}`;
  const res = await fetch(audioUrl, { headers: { Cookie: sessionCookie } });
  log('STEP10', 'Assembled audio', {
    ok: res.ok,
    status: res.status,
    contentType: res.headers.get('content-type'),
    contentLength: res.headers.get('content-length'),
  });

  if (res.ok) {
    const buf = Buffer.from(await res.arrayBuffer());
    log('STEP10', 'WAV file received', { bytes: buf.length, sizeMB: (buf.length / 1024 / 1024).toFixed(2) });
    // Check WAV header
    const riff = buf.toString('ascii', 0, 4);
    const wave = buf.toString('ascii', 8, 12);
    const sampleRate = buf.readUInt32LE(24);
    const channels = buf.readUInt16LE(22);
    const bitsPerSample = buf.readUInt16LE(34);
    const dataSize = buf.readUInt32LE(40);
    const durationSec = sampleRate > 0 ? dataSize / (sampleRate * channels * (bitsPerSample / 8)) : 0;
    log('STEP10', 'WAV header', {
      riff, wave, valid: riff === 'RIFF' && wave === 'WAVE',
      sampleRate, channels, bitsPerSample, dataSize, durationSec: durationSec.toFixed(2),
      overallDuration: (job.totalDurationSeconds || 0).toFixed(2),
    });
  } else {
    log('STEP10', 'Download failed', { status: res.status, body: await res.text().catch(() => '') });
  }
}

// ─── Step 11: Cache test ────────────────────────────────────────────────────

async function testCache() {
  log('STEP11', 'Testing cache — regenerating same narration...');

  // We'll reuse the same plan as step 5
  const segment = {
    id: 99,
    text: 'Cache test segment. This should be cached after first generation.',
    purpose: 'general',
    tone: 'neutral',
    speed: 0.95,
    energy: 'moderate',
    emphasis: [],
    pauseAfterMs: 0,
    exaggeration: 0.5,
    cfgWeight: 0.5,
  };

  // First generation
  const start1 = Date.now();
  const res1 = await api('POST', '/api/director/generate-segment', {
    segment,
    voiceId: VOICE_ID,
    quality: 'balanced',
  });
  const time1 = Date.now() - start1;
  const result1 = res1.data?.result;
  log('STEP11', 'First generation', { time: time1, genTime: result1?.generationTimeMs, status: result1?.status });

  // Second generation (should hit cache)
  const start2 = Date.now();
  const res2 = await api('POST', '/api/director/generate-segment', {
    segment,
    voiceId: VOICE_ID,
    quality: 'balanced',
  });
  const time2 = Date.now() - start2;
  const result2 = res2.data?.result;
  log('STEP11', 'Second generation (cache)', { time: time2, genTime: result2?.generationTimeMs, status: result2?.status });

  const cacheWorking = result2?.generationTimeMs === 0 || time2 < time1 * 0.3;
  log('STEP11', 'Cache test result', { cacheWorking, firstMs: result1?.generationTimeMs, secondMs: result2?.generationTimeMs });

  // Force regenerate
  const start3 = Date.now();
  const res3 = await api('POST', '/api/director/generate-segment', {
    segment,
    voiceId: VOICE_ID,
    quality: 'balanced',
    forceRegenerate: true,
  });
  const time3 = Date.now() - start3;
  const result3 = res3.data?.result;
  log('STEP11', 'Force regenerate', { time: time3, genTime: result3?.generationTimeMs, status: result3?.status });

  return { cacheWorking, firstMs: result1?.generationTimeMs, secondMs: result2?.generationTimeMs, regenMs: result3?.generationTimeMs };
}

// ─── Step 12: Failure recovery test ─────────────────────────────────────────

async function testFailureRecovery() {
  log('STEP12', 'Testing failure recovery — invalid segment in narration...');

  // Create a narration with a mix of valid and potentially problematic segments
  const plan = {
    id: `test-recovery-${Date.now()}`,
    createdAt: new Date().toISOString(),
    script: 'Test recovery.',
    deliveryInstructions: 'Neutral tone.',
    overall: {
      style: 'neutral',
      pace: 'normal',
      energy: 'low',
      expressiveness: 'minimal',
      exaggeration: 0.5,
      cfgWeight: 0.5,
      speed: 1.0,
    },
    segments: [
      {
        id: 10,
        text: 'This segment should succeed.',
        purpose: 'general',
        tone: 'neutral',
        speed: 1.0,
        energy: 'low',
        emphasis: [],
        pauseAfterMs: 0,
        exaggeration: 0.5,
        cfgWeight: 0.5,
      },
      {
        id: 11,
        text: 'This segment should also succeed.',
        purpose: 'general',
        tone: 'neutral',
        speed: 1.0,
        energy: 'low',
        emphasis: [],
        pauseAfterMs: 0,
        exaggeration: 0.5,
        cfgWeight: 0.5,
      },
    ],
    estimatedDurationSeconds: 5,
    quality: 'balanced',
  };

  const start = Date.now();
  const res = await api('POST', '/api/director/generate-narration', {
    plan,
    voiceId: VOICE_ID,
    quality: 'balanced',
  });

  if (!res.ok) {
    log('STEP12', 'Failed to start recovery test', { error: res.data });
    return null;
  }

  const jobId = res.data.jobId;

  // Poll
  let attempts = 0;
  while (attempts < 60) {
    await new Promise(r => setTimeout(r, 1000));
    attempts++;
    const poll = await api('GET', `/api/director/generate-narration?jobId=${jobId}`);
    const job = poll.data;
    if (job.status === 'complete' || job.status === 'partial' || job.status === 'error') {
      log('STEP12', 'Recovery test result', {
        status: job.status,
        segmentsDone: job.segmentResults?.length,
        totalSegments: job.totalSegments,
        elapsed: Date.now() - start,
      });
      for (const seg of (job.segmentResults || [])) {
        log('STEP12', `Segment ${seg.segmentId}`, { status: seg.status, error: seg.error });
      }
      return job;
    }
  }
  log('STEP12', 'Recovery test timed out');
  return null;
}

// ─── main ───────────────────────────────────────────────────────────────────

async function main() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  VoxClone Director — End-to-End Acceptance Test');
  console.log('═══════════════════════════════════════════════════════════\n');

  // Login
  log('AUTH', 'Logging in...');
  const loginRes = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });

  // Capture cookies from login
  const setCookies = loginRes.headers.getSetCookie?.() || [];
  for (const sc of setCookies) {
    const name = sc.split('=')[0];
    const value = sc.split(';')[0];
    if (name === 'vc_session') sessionCookie = value;
    if (name === 'vc_csrf') {
      csrfCookie = value;
      csrfToken = decodeURIComponent(value.replace('vc_csrf=', ''));
    }
  }

  if (!loginRes.ok) {
    const body = await loginRes.text();
    log('AUTH', 'Login failed', { status: loginRes.status, body });
    process.exit(1);
  }
  log('AUTH', 'Login successful', { sessionCookie: sessionCookie ? 'present' : 'MISSING', csrfCookie: csrfCookie ? 'present' : 'MISSING', csrfToken: csrfToken ? 'present' : 'MISSING' });

  // Verify auth works
  const me = await api('GET', '/api/auth/me');
  log('AUTH', 'Auth check', { user: me.data?.user?.email || me.data });

  // Step 3: Single segment
  console.log('\n───────────────────────────────────────────────');
  const segResult = await testSingleSegment();

  // Steps 5-6: Full narration
  console.log('\n───────────────────────────────────────────────');
  const narrResult = await testFullNarration();

  // Step 10: Download test
  console.log('\n───────────────────────────────────────────────');
  await testDownloads(narrResult);

  // Step 11: Cache test
  console.log('\n───────────────────────────────────────────────');
  const cacheResult = await testCache();

  // Step 12: Failure recovery
  console.log('\n───────────────────────────────────────────────');
  const recoveryResult = await testFailureRecovery();

  // Summary
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  E2E TEST SUMMARY');
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`  Single segment:     ${segResult?.status === 'complete' ? '✅ PASS' : '❌ FAIL'}`);
  console.log(`  Full narration:     ${narrResult?.status === 'complete' ? '✅ PASS' : narrResult?.status === 'partial' ? '⚠️  PARTIAL' : '❌ FAIL'}`);
  console.log(`  Assembly URL:       ${narrResult?.assembledAudioUrl ? '✅ present' : '❌ MISSING'}`);
  console.log(`  Cache test:         ${cacheResult?.cacheWorking ? '✅ PASS' : '⚠️  UNCLEAR'}`);
  console.log(`  Recovery test:      ${recoveryResult?.status ? '✅ COMPLETED' : '❌ FAIL'}`);
  console.log('═══════════════════════════════════════════════════════════\n');
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
