'use strict';
// VoxClone offline engine services (release 1.2.0+).
//
// Loaded by the packaged bootstrap entry (scripts/exe-entry.template.cjs) so
// the installed offline build can run its local voice engine without any
// developer environment. Pocket TTS is the sole managed engine:
//
//   Pocket TTS — lightweight Python engine; venv installed alongside the app
//                ($INSTDIR/runtime/pocket/venv); model (~209 MB) staged into
//                the local HF cache dir so the engine never touches the
//                network on a clean machine.
//
// Availability truth: the engine is only reported up after its /health
// endpoint answers with ok=true. Everything degrades silently — the app's
// capability surfaces (diagnostics, /api/provider/health, /api/system) show
// the real state; nothing here ever fakes availability.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const POCKET_PORT = Number(process.env.POCKET_PORT || 8010);

function resolveInstalledExeDir() {
  // process.execPath inside the pkg exe is the exe itself.
  const exeDir = path.dirname(process.execPath);
  if (fs.existsSync(path.join(exeDir, 'runtime', 'pocket'))) return exeDir;
  // Fallbacks: dev run (exe-entry next to the repo's app dir) or pkg snapshot.
  if (fs.existsSync(path.join(__dirname, 'runtime', 'pocket'))) return __dirname;
  return null;
}

const INSTALL_DIR = resolveInstalledExeDir();

function localHfCache() {
  // Prefer the model cache shipped inside the installation
  // ($INSTDIR/models/hf — written by the NSIS installer, read-only at
  // runtime, which is fine: HF_HUB_OFFLINE=1 only ever reads it). Falls back
  // to the per-user seed location used by the web-installer variant.
  if (INSTALL_DIR) {
    const bundled = path.join(INSTALL_DIR, 'models', 'hf');
    if (fs.existsSync(bundled)) return bundled;
  }
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.voxclone');
  return path.join(base, 'VoxClone', 'models', 'hf');
}

function engineRuntimeDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.voxclone');
  return path.join(base, 'VoxCloneStudio', 'runtime');
}

/**
 * Copy the server script to a REAL on-disk path. Two reasons this exists:
 *  1. the portable exe carries the script inside the pkg snapshot, which
 *     Python cannot read directly — it must be extracted before spawning;
 *  2. an installed copy under Program Files cannot write its runtime state
 *     (the Pocket server keeps voice embeddings next to its script), so the
 *     server always runs from a writable copy in the user-data dir.
 */
function prepareServerScript(candidates, destName) {
  const runtimeDir = engineRuntimeDir();
  for (const c of candidates) {
    try {
      if (!c || !fs.existsSync(c)) continue;
      const destDir = path.join(runtimeDir, path.basename(destName, '.py'));
      fs.mkdirSync(destDir, { recursive: true });
      const dest = path.join(destDir, path.basename(destName));
      fs.writeFileSync(dest, fs.readFileSync(c));
      console.log(`[engines] ${path.basename(destName, '.py')}: server script prepared at ${dest}`);
      return dest;
    } catch (err) {
      console.warn(`[engines] ${destName}: script preparation failed (${err.message}).`);
    }
  }
  return null;
}

function resolvePocketServer() {
  const candidates = [];
  if (INSTALL_DIR) candidates.push(path.join(INSTALL_DIR, 'runtime', 'pocket', 'server.py'));
  candidates.push(path.join(__dirname, 'selfhosted', 'pocket', 'server.py'));
  return prepareServerScript(candidates, 'pocket-server.py');
}

function findPython() {
  // 1. Bundled runtime Python (the offline install layout).
  if (INSTALL_DIR) {
    const bundled = path.join(INSTALL_DIR, 'runtime', 'python', 'python.exe');
    if (fs.existsSync(bundled)) return bundled;
  }
  // 2. Development fallback: explicit env override only. The packaged app
  //    must never silently depend on a developer machine layout.
  return null;
}

function resolvePocketPython() {
  // Pocket ships with its own dependency venv (pocket-tts + torch + fastapi)
  // in the offline install layout; the shared runtime python is only a dev
  // fallback where the system interpreter already carries the packages.
  if (INSTALL_DIR) {
    const venv = path.join(INSTALL_DIR, 'runtime', 'pocket', 'venv', 'Scripts', 'python.exe');
    if (fs.existsSync(venv)) return venv;
  }
  return findPython();
}

/**
 * Make a bundled venv relocatable. venvs record the absolute path of their
 * build-machine base interpreter in pyvenv.cfg; on a clean machine that
 * original base does not exist, so point `home` at the python runtime shipped
 * inside the installation. Idempotent: only rewrites when the recorded base
 * is missing.
 */
function fixupVenvHome(venvDir, basePythonDir) {
  try {
    const cfgPath = path.join(venvDir, 'pyvenv.cfg');
    if (!fs.existsSync(cfgPath) || !basePythonDir || !fs.existsSync(basePythonDir)) return;
    const text = fs.readFileSync(cfgPath, 'utf8');
    const match = text.match(/^home\s*=\s*(.+)\s*$/m);
    if (!match) return;
    if (fs.existsSync(match[1].trim())) return; // original base still present
    fs.writeFileSync(cfgPath, text.replace(/^home\s*=.*$/m, `home = ${basePythonDir}`));
    console.log(`[engines] venv base repointed to the bundled python: ${venvDir}`);
  } catch (err) {
    console.warn(`[engines] venv base fixup failed for ${venvDir} (${err.message}).`);
  }
}

function engineEnv(modelCache) {
  const env = { ...process.env };
  env.HF_HUB_OFFLINE = '1';
  env.TRANSFORMERS_OFFLINE = '1';
  // Redirect the HF cache to the install-managed directory so model blobs
  // shipped with the installer are found offline and user models stay out of
  // the app's own data.
  env.HF_HOME = modelCache;
  env.HUGGINGFACE_HUB_CACHE = path.join(modelCache, 'hub');
  return env;
}

function startEngine({ name, scriptPath, executable, pythonArgs, port, env, onReadyLog }) {
  if (!scriptPath || !fs.existsSync(scriptPath)) {
    console.warn(`[engines] ${name}: server script not found (${scriptPath || 'n/a'}) — engine will be reported unavailable.`);
    return null;
  }
  // The engine runs on its own interpreter (its dependency venv when the
  // install layout ships one); findPython() is the shared fallback.
  const python = (executable && fs.existsSync(executable)) ? executable : findPython();
  if (!python) {
    console.warn('[engines] python runtime not found in the installation — the local engine will be reported unavailable.');
    return null;
  }
  try {
    const child = spawn(python, pythonArgs, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: false,
    });
    child.stdout.on('data', (d) => {
      const line = String(d);
      if (onReadyLog && line.includes(onReadyLog)) return;
      if (process.env.VOXCLONE_ENGINE_DEBUG === '1') process.stdout.write(`[engines:${name}] ${line}`);
    });
    child.stderr.on('data', (d) => {
      if (process.env.VOXCLONE_ENGINE_DEBUG === '1') process.stderr.write(`[engines:${name}] ${String(d)}`);
    });
    child.on('exit', (code) => {
      console.warn(`[engines] ${name}: server exited (code ${code}). Restart the app to retry.`);
    });
    return child;
  } catch (err) {
    console.warn(`[engines] ${name}: failed to start (${err.message}).`);
    return null;
  }
}

function probeHealth(port, pathName, cb) {
  const req = http.get({ host: '127.0.0.1', port, path: pathName, timeout: 1200 }, (res) => {
    let body = '';
    res.on('data', (c) => { body += c; });
    res.on('end', () => {
      try {
        const data = JSON.parse(body);
        cb(Boolean(data && data.ok));
      } catch {
        cb(false);
      }
    });
  });
  req.on('timeout', () => { req.destroy(); cb(false); });
  req.on('error', () => cb(false));
}

function waitUntilHealthy(name, port, pathName, attempts, intervalMs, cb) {
  let n = 0;
  const tick = () => {
    n += 1;
    probeHealth(port, pathName, (ok) => {
      if (ok) {
        console.log(`[engines] ${name}: ready on port ${port}.`);
        cb(true);
      } else if (n >= attempts) {
        console.warn(`[engines] ${name}: not healthy after ${attempts} probes — reported unavailable.`);
        cb(false);
      } else {
        setTimeout(tick, intervalMs);
      }
    });
  };
  tick();
}

// --------------------------------------------------------------- start-up
function startEngines() {
  const started = [];
  if (!INSTALL_DIR) {
    console.warn('[engines] bundled engine layout not found next to the executable — engine not started.');
    return started;
  }
  const modelCache = localHfCache();
  const env = engineEnv(modelCache);
  const bundledBasePython = path.join(INSTALL_DIR, 'runtime', 'python');
  // Venvs bundled with the installer may carry build-machine paths in
  // pyvenv.cfg — repoint them at the bundled python before spawning.
  fixupVenvHome(path.join(INSTALL_DIR, 'runtime', 'pocket', 'venv'), bundledBasePython);

  // --- Pocket TTS (the sole voice engine) ---
  const pocketServer = resolvePocketServer();
  const pocket = startEngine({
    name: 'pocket',
    scriptPath: pocketServer,
    executable: resolvePocketPython(),
    pythonArgs: [pocketServer, '--port', String(POCKET_PORT)],
    port: POCKET_PORT,
    env,
  });
  if (pocket) {
    started.push(pocket);
    waitUntilHealthy('pocket', POCKET_PORT, '/health', 120, 1000, () => undefined);
  }
  return started;
}

// --------------------------------------------------------------- shutdown
function installExitHooks(children) {
  const killAll = () => {
    for (const c of children) {
      if (c && typeof c.kill === 'function') {
        try { c.kill(); } catch { /* already gone */ }
      }
    }
  };
  process.on('exit', killAll);
  process.on('SIGINT', () => { killAll(); process.exit(0); });
  process.on('SIGTERM', () => { killAll(); process.exit(0); });
}

function startAllEngines() {
  let children = [];
  try {
    children = startEngines();
  } catch (err) {
    console.warn(`[engines] engine start-up failed (${err.message}) — continuing without the local engine.`);
  }
  installExitHooks(children);
  return children;
}

module.exports = { startAllEngines, findPython, localHfCache, fixupVenvHome };
