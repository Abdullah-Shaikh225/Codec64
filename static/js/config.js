/**
 * config.js
 * Codec64 Client-Side Configuration
 *
 * Priority order for credentials:
 *   1. static/js/env.js   — local dev file (gitignored, never committed)
 *   2. /api/get-config    — Vercel serverless endpoint (production)
 *   3. localStorage       — quick browser console override
 *
 * Exposes:
 *   window.supabaseConfig         — the resolved config object (or { url: null, anonKey: null })
 *   window.supabaseConfigPromise  — a Promise that resolves when config is ready
 *   Event 'supabaseConfigReady'   — dispatched on document when config is resolved
 */

(function () {
    let _resolve;
    window.supabaseConfigPromise = new Promise(function (resolve) {
        _resolve = resolve;
    });

    let _finalized = false;
    function finalize(url, anonKey, source) {
        if (_finalized) return; // prevent double-resolve
        _finalized = true;
        window.supabaseConfig = { url: url || null, anonKey: anonKey || null };
        if (url && anonKey) {
            console.log('[Codec64 Config] Loaded from ' + source + '.');
        } else {
            console.warn('[Codec64 Config] Config incomplete (' + source + ').');
        }
        document.dispatchEvent(new Event('supabaseConfigReady'));
        _resolve(window.supabaseConfig);
    }

    // Priority 1: env.js injects window.ENV_* variables (local dev, no server needed)
    var winUrl = window.ENV_SUPABASE_URL;
    var winKey = window.ENV_SUPABASE_ANON_KEY;

    if (winUrl && winKey) {
        finalize(winUrl, winKey, 'env.js (local dev mode)');
        return;
    }

    // Priority 2: localStorage override (browser console shortcut)
    var lsUrl = localStorage.getItem('CODEC64_SUPABASE_URL');
    var lsKey = localStorage.getItem('CODEC64_SUPABASE_ANON_KEY');

    if (lsUrl && lsKey) {
        finalize(lsUrl, lsKey, 'localStorage override');
        return;
    }

    // Priority 3: Vercel serverless endpoint (production deployment)
    // Uses AbortController for a 4-second timeout to prevent long hangs
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timeoutId = setTimeout(function () {
        if (controller) controller.abort();
        finalize(null, null, 'timeout (fetch took >4s)');
    }, 4000);

    fetch('/api/get-config', controller ? { signal: controller.signal } : {})
        .then(function (res) {
            if (!res.ok) throw new Error('Config API returned ' + res.status);
            return res.json();
        })
        .then(function (data) {
            clearTimeout(timeoutId);
            if (!data.url || !data.anonKey) throw new Error('Incomplete config from server.');
            finalize(data.url, data.anonKey, '/api/get-config (production)');
        })
        .catch(function (err) {
            clearTimeout(timeoutId);
            if (err.name === 'AbortError') return; // already handled by timeout
            console.warn('[Codec64 Config] Could not load config:', err.message);
            finalize(null, null, 'fallback (failed: ' + err.message + ')');
        });
})();
