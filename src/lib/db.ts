import 'server-only';
import { PrismaClient } from '@prisma/client';
import { PrismaD1 } from '@prisma/adapter-d1';
import { ensureD1Schema } from './d1-schema';
import { d1Binding } from './runtime';

// ---------------------------------------------------------------------------
// Two runtimes, one export:
//
//  * Cloudflare Workers (the hosted site): the native Prisma engine cannot
//    load there — workerd bans eval and .node binaries — so the client is
//    constructed with the D1 driver adapter over the env.DB binding. The
//    first call on this path awaits the idempotent schema bootstrap
//    (d1-schema.ts), since the Sites pipeline has no SQL console.
//
//  * Plain Node (dev server, tests, `next build`, the packaged exe): the
//    classic client with DATABASE_URL, exactly as before. The driverAdapters
//    preview flag is additive — an adapter is simply not passed.
//
// Construction is deferred to the first property access (Proxy below) so
// that getCloudflareContext() only ever runs inside a request — it throws
// outside an OpenNext context, e.g. at module evaluation during build.
// ---------------------------------------------------------------------------

interface PrismaHandle {
  client: PrismaClient;
  /**
   * Resolves once the D1 bootstrap DDL has run (immediately in Node). A
   * function, not a stored promise, so a failed bootstrap is retried on the
   * next query rather than cached for the life of the isolate.
   */
  ready: () => Promise<void>;
}

const globalForPrisma = globalThis as unknown as { voxclonePrismaHandle?: PrismaHandle };

function createHandle(): PrismaHandle {
  const binding = d1Binding();
  if (binding) {
    // Errors past this point are real Workers failures and must surface:
    // falling back to the native client would only fail later on eval.
    //
    // Import the WASM client explicitly. `@prisma/client`'s exports map
    // resolves the `node` condition (esbuild builds this bundle with
    // platform:"node") to index.js → runtime/library.js, whose engine
    // loader calls eval — banned in workerd. The `./wasm` subpath skips
    // condition matching entirely: it loads query_engine_bg.wasm, which
    // OpenNext's wrangler-external plugin leaves for wrangler to bundle.
    const { PrismaClient: WasmClient } = require('.prisma/client/wasm') as {
      PrismaClient: typeof PrismaClient;
    };
    const client = new WasmClient({
      adapter: new PrismaD1(binding as ConstructorParameters<typeof PrismaD1>[0]),
    }) as unknown as PrismaClient;
    // Gate every query behind the schema bootstrap; a rejection here
    // surfaces as a clear query failure rather than "no such table".
    return { client, ready: () => ensureD1Schema(binding) };
  }
  return { client: new PrismaClient(), ready: () => Promise.resolve() };
}

function getHandle(): PrismaHandle {
  return (globalForPrisma.voxclonePrismaHandle ??= createHandle());
}

/** Wrap a model delegate (prisma.user) so its methods await `ready`. */
function wrapMember(member: object): unknown {
  return new Proxy(member, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof value === 'function') {
        return (...args: unknown[]) => {
          const { ready } = getHandle();
          return ready().then(() => (value as (...a: unknown[]) => unknown).apply(target, args));
        };
      }
      if (value && typeof value === 'object') return wrapMember(value);
      return value;
    },
  });
}

export const prisma: PrismaClient = new Proxy({} as object, {
  get(_target, prop) {
    const { client, ready } = getHandle();
    const value = Reflect.get(client, prop);
    if (typeof value === 'function') {
      return (...args: unknown[]) =>
        ready().then(() => (value as (...a: unknown[]) => unknown).apply(client, args));
    }
    if (value && typeof value === 'object') return wrapMember(value);
    return value;
  },
}) as unknown as PrismaClient;
