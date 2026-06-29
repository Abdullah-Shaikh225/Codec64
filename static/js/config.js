/**
 * config.js
 * Codec64 Client-Side Configuration
 *
 * Priority order for credentials:
 *   1. static/js/env.js   — local dev file (gitignored, never committed)
 *   2. /api/get-config    — Vercel serverless endpoint (production)
 *   3. localStorage       — quick browser console override
 */

(function () {
    // Priority 1: env.js injects window.ENV_* variables (local dev, no server needed)
    const winUrl  = window.ENV_SUPABASE_URL;
    const winKey  = window.ENV_SUPABASE_ANON_KEY;

    if (winUrl && winKey) {
        window.supabaseConfig = { url: winUrl, anonKey: winKey };
        console.log('[Codec64 Config] Loaded from env.js (local dev mode).');
        document.dispatchEvent(new Event('supabaseConfigReady'));
        return;
    }

    // Priority 2: localStorage override (browser console shortcut)
    const lsUrl = localStorage.getItem('CODEC64_SUPABASE_URL');
    const lsKey = localStorage.getItem('CODEC64_SUPABASE_ANON_KEY');

    if (lsUrl && lsKey) {
        window.supabaseConfig = { url: lsUrl, anonKey: lsKey };
        console.log('[Codec64 Config] Loaded from localStorage override.');
        document.dispatchEvent(new Event('supabaseConfigReady'));
        return;
    }

    // Priority 3: Vercel serverless endpoint (production deployment)
    fetch('/api/get-config')
        .then(function (res) {
            if (!res.ok) throw new Error('Config API returned ' + res.status);
            return res.json();
        })
        .then(function (data) {
            if (!data.url || !data.anonKey) throw new Error('Incomplete config from server.');
            window.supabaseConfig = { url: data.url, anonKey: data.anonKey };
            console.log('[Codec64 Config] Loaded from /api/get-config (production).');
            document.dispatchEvent(new Event('supabaseConfigReady'));
        })
        .catch(function (err) {
            console.warn('[Codec64 Config] Could not load config:', err.message);
            window.supabaseConfig = { url: null, anonKey: null };
            document.dispatchEvent(new Event('supabaseConfigReady'));
        });
})();
