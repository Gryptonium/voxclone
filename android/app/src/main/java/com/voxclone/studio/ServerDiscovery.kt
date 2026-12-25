package com.voxclone.studio

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import android.util.Log

/**
 * Discovers the VoxClone Studio PC via mDNS/DNS-SD (`_voxclone._tcp`), which
 * the PC advertises through scripts/advertise-mdns.mjs.
 *
 * NsdManager quirks this class defends against (they are real on API 29-33):
 *  - resolveService must not be called in parallel or in a tight loop; we
 *    serialize through a busy flag and resolve exactly one service per pass.
 *  - Resolution can silently never call back; a hard timeout bounds every
 *    pass so callers always get exactly one terminal signal.
 *  - stopServiceDiscovery must be called even on failure paths or the system
 *    leaks the listener and logs complaints.
 *
 * One pass = discover (5 s cap) -> resolve first `_voxclone._tcp` answer
 * (5 s cap, one retry) -> callback exactly once (result or null).
 */
class ServerDiscovery(
    context: Context,
    private val onResult: (host: String?, port: Int) -> Unit,
) {
    companion object {
        private const val TAG = "VoxCloneDiscovery"
        private const val SERVICE_TYPE = "_voxclone._tcp"
        private const val DISCOVER_TIMEOUT_MS = 5_000L
        private const val RESOLVE_TIMEOUT_MS = 5_000L
    }

    private val nsdManager =
        context.applicationContext.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private var resolveListener: NsdManager.ResolveListener? = null
    private var resolveRetried = false

    private var discoverTimedOut = false
    private var resolveTimedOut = false
    private var finished = false

    private val timeoutRunnable = Runnable {
        if (!finished) {
            Log.w(TAG, "pass timed out (discovering=$discoveryListener resolving=$resolveListener)")
            finish(null, 0)
        }
    }

    /** Runs one discovery pass. Safe to call again after the previous one finished. */
    fun discoverOnce() {
        if (discoveryListener != null || resolveListener != null) {
            Log.w(TAG, "pass skipped: previous pass still active")
            return
        }
        finished = false
        resolveRetried = false
        mainHandler.postDelayed(timeoutRunnable, DISCOVER_TIMEOUT_MS + RESOLVE_TIMEOUT_MS)

        Log.d(TAG, "pass start: browsing $SERVICE_TYPE")
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) {
                Log.d(TAG, "browsing started")
            }

            override fun onServiceFound(found: NsdServiceInfo) {
                if (finished || resolveListener != null) return
                Log.d(TAG, "found ${found.serviceName}; resolving")
                stopDiscoveryLocked()
                resolve(found)
            }

            override fun onServiceLost(lost: NsdServiceInfo) {
                Log.d(TAG, "lost ${lost.serviceName}")
            }

            override fun onDiscoveryStopped(serviceType: String) {
                Log.d(TAG, "browsing stopped")
            }

            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                Log.w(TAG, "discover start failed code=$errorCode")
                finish(null, 0)
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {
                // The pass is already ending; nothing useful left to do.
                Log.w(TAG, "discover stop failed code=$errorCode")
            }
        }
        discoveryListener = listener
        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (e: Exception) {
            Log.w(TAG, "discoverServices threw: $e")
            finish(null, 0)
        }
    }

    private fun resolve(found: NsdServiceInfo) {
        val listener = object : NsdManager.ResolveListener {
            override fun onServiceResolved(resolved: NsdServiceInfo) {
                val host = resolved.host?.hostAddress
                val port = resolved.port
                if (host == null || host.contains('%')) {
                    // Link-local IPv6 with a scope id is not usable in a URL.
                    Log.w(TAG, "resolved to unusable host=${resolved.host} port=$port")
                    retryOrFinishNull()
                    return
                }
                Log.d(TAG, "resolved ${resolved.serviceName} -> http://$host:$port")
                finish(host, port)
            }

            override fun onResolveFailed(found: NsdServiceInfo, errorCode: Int) {
                Log.w(TAG, "resolve failed for ${found.serviceName} code=$errorCode")
                retryOrFinishNull()
            }
        }
        resolveListener = listener
        try {
            nsdManager.resolveService(found, listener)
        } catch (e: Exception) {
            Log.w(TAG, "resolveService threw: $e")
            finish(null, 0)
        }
    }

    private fun retryOrFinishNull() {
        if (!resolveRetried) {
            resolveRetried = true
            Log.d(TAG, "retrying discovery once")
            // Full restart of the pass; discovery listener already stopped.
            mainHandler.post {
                if (!finished) {
                    val l = discoveryListener
                    discoveryListener = null
                    if (l != null) {
                        try { nsdManager.stopServiceDiscovery(l) } catch (_: Exception) {}
                    }
                    resolveListener = null
                    startDiscoveryInternal()
                }
            }
        } else {
            finish(null, 0)
        }
    }

    private fun startDiscoveryInternal() {
        // Re-discover after a failed resolve: rebuild the listener fresh.
        // (discoverOnce guards re-entry via the listener fields, both null here.)
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) {}
            override fun onServiceFound(found: NsdServiceInfo) {
                if (finished || resolveListener != null) return
                Log.d(TAG, "retry found ${found.serviceName}; resolving")
                stopDiscoveryLocked()
                resolve(found)
            }
            override fun onServiceLost(lost: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                finish(null, 0)
            }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        discoveryListener = listener
        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (e: Exception) {
            finish(null, 0)
        }
    }

    private fun stopDiscoveryLocked() {
        val l = discoveryListener ?: return
        discoveryListener = null
        try {
            nsdManager.stopServiceDiscovery(l)
        } catch (e: Exception) {
            Log.w(TAG, "stopServiceDiscovery threw: $e")
        }
    }

    /** Terminal: exactly-once callback + full cleanup. */
    private fun finish(host: String?, port: Int) {
        if (finished) return
        finished = true
        mainHandler.removeCallbacks(timeoutRunnable)
        stopDiscoveryLocked()
        val rl = resolveListener
        resolveListener = null
        // NsdManager has no cancel for a resolve in flight; the listener may
        // still fire once — the finished flag makes it a no-op.
        @Suppress("UNUSED_EXPRESSION") rl
        mainHandler.post { onResult(host, port) }
    }
}
