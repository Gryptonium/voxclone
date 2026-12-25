// Next.js server startup hook. M19b: a server started with
// VOCLONE_NODE_ROLE=worker becomes a generation node for the hosted site
// (src/lib/node-worker.ts). Every other server — dev, the desktop exe, the
// hosted Worker itself — starts exactly as before.
export async function register() {
  // The import stays inside the NEXT_RUNTIME check so the edge build of this
  // file (compiled because middleware exists) drops it.
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.VOCLONE_NODE_ROLE === 'worker') {
    const { startNodeWorkerFromEnv } = await import('./lib/node-worker');
    const worker = await startNodeWorkerFromEnv();
    // On shutdown, finish and report the current job rather than abandoning
    // its lease (an abandoned lease is retried after it expires anyway).
    process.once('SIGTERM', () => {
      void worker.stop().finally(() => process.exit(0));
    });
  }
}
