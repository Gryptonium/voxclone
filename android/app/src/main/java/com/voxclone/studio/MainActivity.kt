package com.voxclone.studio

import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Bundle
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.Toast

/**
 * VoxClone Studio thin client.
 *
 * Loads the studio UI served by the PC (Next.js on :3200) in a full-screen
 * WebView. All compute stays on the PC; this app is the tablet-side shell.
 * The one non-obvious piece is the file-upload bridge below
 * (onShowFileChooser) — without it every WAV-upload flow in the studio hangs
 * silently on Android.
 */
class MainActivity : Activity() {

    companion object {
        // Overridden from prefs once the user sets a server; this is the
        // first-boot default (this PC's LAN address, dev stack port).
        // NOTE: this PC's DHCP lease has already moved once (10.242.118.76 →
        // 10.46.160.76 the same day). If the tablet ever shows the error view
        // after a network change, the Studio-server menu fixes it in place.
        const val DEFAULT_SERVER_URL = "http://10.46.160.76:3200"
        private const val PREFS = "voxclone"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_SERVER_AUTO = "server_auto"
        private const val KEY_DISCOVERED_URL = "discovered_url"
        private const val KEY_DISCOVERED_AT = "discovered_at"
        // A cached discovery older than this is treated as stale: the PC's IP
        // may have moved, so a fresh pass runs instead.
        private const val DISCOVERY_CACHE_MS = 5 * 60 * 1000L
        private const val FILE_CHOOSER_REQUEST = 1001
    }

    private lateinit var webView: WebView
    private lateinit var errorView: View
    private lateinit var prefs: SharedPreferences
    private var uploadCallback: ValueCallback<Array<Uri>>? = null
    private var discovery: ServerDiscovery? = null
    private var selfHealing = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        webView = findViewById(R.id.webview)
        errorView = findViewById(R.id.error_view)

        errorView.findViewById<View>(R.id.retry_button).setOnClickListener {
            errorView.visibility = View.GONE
            // With auto-discovery on, Retry means "look for the PC again",
            // not "reload the URL that just failed".
            if (isAutoDiscoverEnabled() && !selfHealing) {
                startSelfHealDiscovery(force = true)
            } else {
                loadStudio()
            }
        }

        configureWebView()

        // First launch with no saved URL: let the user confirm/set the server
        // before the first load, so a stale default IP doesn't look like an
        // app bug.
        if (!prefs.contains(KEY_SERVER_URL)) {
            showServerDialog(firstLaunch = true)
        } else {
            // Prefer a fresh discovered address (the PC's DHCP lease may have
            // moved since last run); else the saved URL. Discovery runs in the
            // background and only updates the cache — it never interrupts a
            // page the user is already looking at.
            val cached = freshDiscoveredUrl()
            if (cached != null && cached != currentServerUrl()) {
                prefs.edit().putString(KEY_SERVER_URL, cached).apply()
            }
            loadStudio()
            if (isAutoDiscoverEnabled()) {
                startSelfHealDiscovery(force = false)
            }
        }
    }

    private fun isAutoDiscoverEnabled(): Boolean =
        prefs.getBoolean(KEY_SERVER_AUTO, true)

    private fun freshDiscoveredUrl(): String? {
        val url = prefs.getString(KEY_DISCOVERED_URL, null) ?: return null
        val at = prefs.getLong(KEY_DISCOVERED_AT, 0L)
        return if (System.currentTimeMillis() - at < DISCOVERY_CACHE_MS) url else null
    }

    /**
     * One discovery pass. `force` = the page failed and we want a new URL
     * loaded; otherwise the result only refreshes the cache (no reload).
     */
    private fun startSelfHealDiscovery(force: Boolean) {
        if (selfHealing) return
        selfHealing = true
        discovery = ServerDiscovery(this) { host, port ->
            selfHealing = false
            discovery = null
            if (host == null) {
                // Nothing found: show/keep the error view so the user still
                // has Retry + the manual Server dialog.
                if (force) showError()
                return@ServerDiscovery
            }
            val url = "http://$host:$port"
            prefs.edit()
                .putString(KEY_DISCOVERED_URL, url)
                .putLong(KEY_DISCOVERED_AT, System.currentTimeMillis())
                .apply()
            if (force && url != currentServerUrl()) {
                // Self-heal: the saved URL was dead, discovery found the PC
                // elsewhere — adopt it and load without asking.
                prefs.edit().putString(KEY_SERVER_URL, url).apply()
                errorView.visibility = View.GONE
                loadStudio()
            }
        }.also { it.discoverOnce() }
    }

    private fun currentServerUrl(): String =
        prefs.getString(KEY_SERVER_URL, DEFAULT_SERVER_URL) ?: DEFAULT_SERVER_URL

    private fun loadStudio() {
        webView.loadUrl(currentServerUrl())
    }

    private fun configureWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            // Generated-speech <audio> may autoplay after a web-side tap; don't
            // require a second native gesture.
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        }

        // Persist cookies so the studio's vc_session login survives app
        // restarts; flush on pause (below) so a force-stop can't lose it.
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, true)
        }

        webView.webViewClient = object : WebViewClient() {
            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError
            ) {
                // Main-frame network errors (PC off, wrong IP, server down)
                // get the friendly error view; subresource noise is ignored so
                // a single failed asset doesn't hide a working page.
                if (request.isForMainFrame) {
                    showError()
                }
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val host = request.url.host ?: return false
                // Stay in-app for the studio host; hand anything else to the
                // system browser (e.g. docs links, external auth).
                return host != Uri.parse(currentServerUrl()).host
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            // The file-upload bridge: the studio's <input type=file> flows
            // (voice cloning WAV upload, consent audio) end up here. Without
            // this override Android WebView silently no-ops the input.
            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams
            ): Boolean {
                uploadCallback?.onReceiveValue(null)
                uploadCallback = callback
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                return try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST)
                    true
                } catch (e: Exception) {
                    uploadCallback = null
                    callback.onReceiveValue(null)
                    false
                }
            }
        }

        // Downloads (generated WAVs) go through the system DownloadManager into
        // public Downloads; minSdk 29 means no storage permission needed.
        webView.setDownloadListener { url, _, userAgent, contentDisposition, _ ->
            try {
                val request = DownloadManager.Request(Uri.parse(url)).apply {
                    setMimeType("audio/wav")
                    addRequestHeader("User-Agent", userAgent)
                    setTitle("VoxClone audio")
                    setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    setDestinationInExternalPublicDir(
                        android.os.Environment.DIRECTORY_DOWNLOADS,
                        "voxclone-${System.currentTimeMillis()}.wav"
                    )
                }
                getSystemService(DownloadManager::class.java).enqueue(request)
            } catch (e: Exception) {
                Toast.makeText(this, "Download failed: ${e.message}", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun showError() {
        errorView.findViewById<android.widget.TextView>(R.id.error_detail).text =
            getString(R.string.error_detail, currentServerUrl())
        errorView.visibility = View.VISIBLE
        // The error path is where discovery pays for itself: the PC may just
        // have a new IP. One automatic pass; success adopts it silently.
        if (isAutoDiscoverEnabled() && !selfHealing) {
            startSelfHealDiscovery(force = true)
        }
    }

    private fun showServerDialog(firstLaunch: Boolean) {
        val input = EditText(this).apply {
            setHint("http://<pc-ip>:3200")
            setText(currentServerUrl())
            setSelection(text.length)
        }
        val autoCheck = android.widget.CheckBox(this).apply {
            text = getString(R.string.server_auto_label)
            isChecked = isAutoDiscoverEnabled()
        }
        val box = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            val pad = (16 * resources.displayMetrics.density).toInt()
            setPadding(pad, 0, pad, 0)
            addView(input)
            addView(autoCheck)
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.server_title)
            .setMessage(R.string.server_message)
            .setView(box)
            .setCancelable(!firstLaunch)
            .setPositiveButton(R.string.server_save) { _, _ ->
                val url = input.text.toString().trim().trimEnd('/')
                prefs.edit()
                    .putString(KEY_SERVER_URL, url)
                    .putBoolean(KEY_SERVER_AUTO, autoCheck.isChecked)
                    .apply()
                errorView.visibility = View.GONE
                loadStudio()
            }
            .apply { if (!firstLaunch) setNegativeButton(R.string.server_cancel, null) }
            .show()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == FILE_CHOOSER_REQUEST) {
            val callback = uploadCallback ?: return
            uploadCallback = null
            if (resultCode != RESULT_OK || data == null) {
                callback.onReceiveValue(null)
                return
            }
            // Grant the webview's origin read access to whatever was picked,
            // including multi-select ClipData.
            val uris = mutableListOf<Uri>()
            data.data?.let { uris.add(it) }
            data.clipData?.let { clip ->
                for (i in 0 until clip.itemCount) uris.add(clip.getItemAt(i).uri)
            }
            uris.forEach { uri ->
                try {
                    contentResolver.takePersistableUriPermission(
                        uri, Intent.FLAG_GRANT_READ_URI_PERMISSION
                    )
                } catch (_: SecurityException) {
                    // Not persistable (e.g. some providers) — the one-shot
                    // grant from OPEN_DOCUMENT still applies for this result.
                }
            }
            callback.onReceiveValue(uris.toTypedArray())
        }
    }

    override fun onPause() {
        // Flush cookies + web storage before any process death so the login
        // session survives a force-stop (review focus #4).
        webView.onPause()
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, Menu.FIRST, 0, getString(R.string.server_title))
            .setShowAsAction(MenuItem.SHOW_AS_ACTION_NEVER)
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        if (item.itemId == Menu.FIRST) {
            showServerDialog(firstLaunch = false)
            return true
        }
        return super.onOptionsItemSelected(item)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        // Back navigates web history; only exits at the root page.
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }
}
