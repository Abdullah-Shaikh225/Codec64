/**
 * auth.js
 * Codec64 SaaS Authentication & Session Management
 *
 * IMPORTANT: This module waits for `window.supabaseConfigPromise` (from config.js)
 * before performing ANY auth checks or redirects. This eliminates the race condition
 * where unauthenticated users could bypass the login gate because `isConfigured()`
 * returned false while the async config fetch was still in flight.
 */

(function () {
    let supabase = null;

    function clearSupabaseSession() {
        try {
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const key = localStorage.key(i);
                if (key && key.startsWith('sb-')) {
                    localStorage.removeItem(key);
                }
            }
        } catch (e) {
            console.error('[Codec64 Auth] Error clearing Supabase session:', e);
        }
    }

    // 1. Initialize Supabase client from loaded config
    function initSupabase() {
        if (typeof window.supabase === 'undefined') {
            console.warn('[Codec64 Auth] Supabase JS SDK not loaded.');
            return null;
        }
        const cfg = window.supabaseConfig;
        if (!cfg || !cfg.url || !cfg.anonKey) {
            console.warn('[Codec64 Auth] Supabase config missing or incomplete.');
            return null;
        }
        try {
            const { createClient } = window.supabase;
            supabase = createClient(cfg.url, cfg.anonKey, {
                auth: {
                    autoRefreshToken: true,
                    persistSession: true,
                    detectSessionInUrl: true,
                },
                global: {
                    fetch: (url, options = {}) => {
                        // Add a 5-second timeout to all Supabase fetches
                        const controller = new AbortController();
                        const timeoutId = setTimeout(() => controller.abort(), 5000);
                        return fetch(url, { ...options, signal: controller.signal })
                            .catch(err => {
                                if (url.includes('/auth/v1/token')) {
                                    console.warn('[Codec64 Auth] Token refresh failed network request. Clearing session to stop loop.');
                                    clearSupabaseSession();
                                }
                                throw err;
                            })
                            .finally(() => clearTimeout(timeoutId));
                    }
                }
            });
            return supabase;
        } catch (e) {
            console.error('[Codec64 Auth] Failed to initialize Supabase client:', e);
            return null;
        }
    }

    // Helper to get normalized page filename supporting clean URLs
    function getPageName() {
        const pathname = window.location.pathname.toLowerCase();
        let name = pathname.substring(pathname.lastIndexOf('/') + 1);
        if (!name) return 'index.html';
        if (!name.includes('.')) {
            name += '.html';
        }
        return name;
    }

    // 2. Auth Helper Methods
    const Auth = {
        get client() {
            if (!supabase) {
                initSupabase();
            }
            return supabase;
        },

        // Check if supabase is ready
        isConfigured() {
            return this.client !== null;
        },

        // Timeout helper — resolves to null if the promise takes too long
        _withTimeout(promise, ms = 3000) {
            return Promise.race([
                promise,
                new Promise(resolve => setTimeout(() => resolve(null), ms))
            ]);
        },

        // Get current user session (with timeout protection)
        async getSession() {
            await window.supabaseConfigPromise;
            if (!this.isConfigured()) return null;
            try {
                const result = await this._withTimeout(supabase.auth.getSession());
                if (!result) return null; // timed out
                const { data: { session }, error } = result;
                if (error) throw error;
                return session;
            } catch (err) {
                console.error("[Auth] Error getting session:", err);
                return null;
            }
        },

        // Fast auth check — skips config await if Supabase is already initialized
        async requireAuth() {
            if (supabase) {
                try {
                    const result = await this._withTimeout(supabase.auth.getSession());
                    if (!result) return null; // timed out
                    return result.data?.session || null;
                } catch (e) {
                    return null;
                }
            }
            return this.getSession();
        },

        // Sign Up with Email & Password
        async signUp(email, password, displayName, phone) {
            if (!this.isConfigured()) {
                throw new Error("Supabase is not configured yet. Please set your credentials in config.js");
            }
            
            // Password strength validation (client-side)
            const strength = this.checkPasswordStrength(password);
            if (strength.score < 3) {
                throw new Error("Password is too weak. " + strength.feedback);
            }

            const { data, error } = await supabase.auth.signUp({
                email,
                password,
                options: {
                    data: {
                        display_name: displayName,
                        avatar_url: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(displayName)}`,
                        phone: phone || ''
                    }
                }
            });

            if (error) throw error;
            return data;
        },

        // Sign In with Email & Password
        async signIn(email, password) {
            if (!this.isConfigured()) {
                throw new Error("Supabase is not configured yet. Please set your credentials in config.js");
            }

            const { data, error } = await supabase.auth.signInWithPassword({
                email,
                password
            });

            if (error) {
                // Supabase returns a generic "Invalid login credentials" for both
                // wrong passwords AND unconfirmed emails. Check if the user exists
                // but hasn't confirmed — give a more helpful message.
                if (error.message === 'Invalid login credentials') {
                    // Try a signUp with the same email — if the user already exists
                    // and is unconfirmed, Supabase returns a specific indicator.
                    // However, the most reliable approach is to attempt signUp and
                    // check the response. For now, enhance the error message:
                    throw new Error(
                        'Invalid login credentials. If you just signed up, ' +
                        'please check your email inbox (and spam folder) for a ' +
                        'confirmation link before logging in.'
                    );
                }
                throw error;
            }
            return data;
        },

        // Sign In with Google OAuth
        async signInWithGoogle() {
            if (!this.isConfigured()) {
                throw new Error("Supabase is not configured yet. Please set your credentials in config.js");
            }

            const { data, error } = await supabase.auth.signInWithOAuth({
                provider: 'google',
                options: {
                    redirectTo: window.location.origin + '/app.html'
                }
            });

            if (error) throw error;
            return data;
        },

        // Sign Out
        async signOut() {
            if (!this.isConfigured()) {
                localStorage.removeItem('sb-' + window.location.hostname + '-auth-token');
                window.location.href = 'index.html';
                return;
            }

            const { error } = await supabase.auth.signOut();
            if (error) console.error("[Auth] Error during signOut:", error);
            
            // Clear localStorage just in case
            localStorage.clear();
            window.location.href = 'index.html';
        },

        // Send Reset Password Magic Link
        async sendPasswordResetLink(email) {
            if (!this.isConfigured()) {
                throw new Error("Supabase is not configured yet. Please set your credentials in config.js");
            }

            const { data, error } = await supabase.auth.resetPasswordForEmail(email, {
                redirectTo: window.location.origin + '/login.html?reset=true'
            });

            if (error) throw error;
            return data;
        },

        // Update User Password (during reset)
        async updatePassword(newPassword) {
            if (!this.isConfigured()) {
                throw new Error("Supabase is not configured yet. Please set your credentials in config.js");
            }

            const { data, error } = await supabase.auth.updateUser({
                password: newPassword
            });

            if (error) throw error;
            return data;
        },

        // Update user display name, avatar URL, alternative email
        async updateProfile(displayName, avatarUrl, alternativeEmail) {
            if (!this.isConfigured()) {
                throw new Error("Supabase is not configured yet. Please set your credentials in config.js");
            }

            const updates = {
                data: {
                    display_name: displayName,
                    avatar_url: avatarUrl,
                    alternative_email: alternativeEmail
                }
            };
            
            const { data, error } = await supabase.auth.updateUser(updates);
            if (error) throw error;

            const user = data.user;
            if (user) {
                const { error: dbError } = await supabase
                    .from('profiles')
                    .update({
                        display_name: displayName,
                        avatar_url: avatarUrl,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', user.id);
                if (dbError) {
                    console.warn('[Auth] Profiles table update failed:', dbError);
                }
            }

            return data;
        },

        // Password Strength Checker
        checkPasswordStrength(password) {
            let score = 0;
            let feedback = "Must contain at least 8 characters, a number, and a letter.";

            if (!password || password.length < 8) {
                return { score: 0, feedback: "Too short (minimum 8 characters)." };
            }
            score++; // Length is ok

            const hasLetter = /[a-zA-Z]/.test(password);
            const hasDigit = /[0-9]/.test(password);
            const hasSpecial = /[^a-zA-Z0-9]/.test(password);

            if (hasLetter) score++;
            if (hasDigit) score++;
            if (hasSpecial) score++;

            if (score === 1) {
                feedback = "Add letters and numbers.";
            } else if (score === 2) {
                feedback = "Add both letters and numbers.";
            } else if (score === 3) {
                feedback = "Weak. Add special characters.";
            } else if (score === 4) {
                feedback = "Strong password!";
            }

            return { score, feedback };
        },

        // Dynamic Navbar / Sidebar Injection
        injectNavbar(session) {
            if (document.querySelector('.nav-bar') || document.querySelector('.app-sidebar')) return;

            if (session && session.user) {
                // ── LOGGED IN: inject sidebar ─────────────────────────────────
                this._injectSidebar(session);
            } else {
                // ── GUEST: inject top navbar ──────────────────────────────────
                this._injectGuestNavbar();
            }
        },

        _injectSidebar(session) {
            const user = session.user;
            const displayName = user.user_metadata?.display_name || user.email.split('@')[0];
            const avatarSeed = encodeURIComponent(displayName);
            const avatarUrl = user.user_metadata?.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${avatarSeed}`;
            const initial = displayName.charAt(0).toUpperCase();
            const filename = getPageName();

            // Helper to mark active link
            const isActive = (page) => filename === page ? 'sidebar-link--active' : '';

            document.body.classList.add('has-sidebar');

            // Mobile hamburger button
            const hamburger = document.createElement('button');
            hamburger.className = 'sidebar-hamburger';
            hamburger.id = 'sidebarHamburger';
            hamburger.setAttribute('aria-label', 'Open menu');
            hamburger.innerHTML = `<span></span><span></span><span></span>`;
            document.body.appendChild(hamburger);

            // Overlay for mobile
            const overlay = document.createElement('div');
            overlay.className = 'sidebar-overlay';
            overlay.id = 'sidebarOverlay';
            document.body.appendChild(overlay);

            // Sidebar element
            const sidebar = document.createElement('aside');
            sidebar.className = 'app-sidebar';
            sidebar.id = 'appSidebar';
            sidebar.setAttribute('aria-label', 'Main navigation');
            sidebar.innerHTML = `
              <div class="sidebar-header">
                <a href="index.html" class="sidebar-logo">
                  <span class="logo-dot"></span>
                  <span class="sidebar-logo-text">Codec64</span>
                </a>
                <button class="sidebar-close" id="sidebarClose" aria-label="Close menu">✕</button>
              </div>

              <div class="sidebar-upload-wrap" style="padding: 10px 16px;">
                <a href="app.html" class="db-upload-btn" style="text-decoration: none;">
                  <span>+</span> Upload Files
                </a>
              </div>

              <nav class="sidebar-nav" aria-label="App navigation">
                <a href="dashboard.html" class="sidebar-link ${filename === 'dashboard.html' && !window.location.hash ? 'sidebar-link--active' : ''}">
                  <span class="sidebar-icon">📊</span><span>Dashboard</span>
                </a>
                <a href="dashboard.html#favorites" class="sidebar-link ${window.location.hash === '#favorites' ? 'sidebar-link--active' : ''}">
                  <span class="sidebar-icon">⭐</span><span>Favorites</span>
                </a>
                <a href="dashboard.html#trash" class="sidebar-link ${window.location.hash === '#trash' ? 'sidebar-link--active' : ''}">
                  <span class="sidebar-icon">🗑️</span><span>Trash</span>
                </a>
                
                <div style="margin: 12px 16px; border-top: 1px solid rgba(255,255,255,0.06);"></div>
                
                <a href="app.html" class="sidebar-link ${isActive('app.html') && !window.location.hash.startsWith('#howItWorks') ? 'sidebar-link--active' : ''}">
                  <span class="sidebar-icon">💻</span><span>App / Code</span>
                </a>
                <a href="app.html#howItWorksView" class="sidebar-link">
                  <span class="sidebar-icon">📖</span><span>Guide</span>
                </a>
                <a href="profile.html" class="sidebar-link ${isActive('profile.html')}">
                  <span class="sidebar-icon">👤</span><span>Profile</span>
                </a>
              </nav>

              <div class="sidebar-spacer"></div>

              <div class="sidebar-footer">
                <div class="sidebar-storage" style="padding: 10px 12px; background: rgba(255,255,255,0.02); border-radius: 10px; margin: 8px 16px; border: 1px solid rgba(255,255,255,0.05);">
                  <div class="sidebar-storage-lbl" style="font-family: var(--mono); font-size: 8px; text-transform: uppercase; letter-spacing: 1px; color: var(--muted2); margin-bottom: 5px;">Storage Usage</div>
                  <div class="sidebar-storage-vals" style="font-size: 11px; color: var(--muted); display: flex; justify-content: space-between; margin-bottom: 6px;">
                    <span id="sidebarStorageUsed">0 B</span>
                    <span>of 100 MB</span>
                  </div>
                  <div class="sidebar-storage-track" style="height: 4px; background: rgba(255,255,255,0.07); border-radius: 2px; overflow: hidden;">
                    <div class="sidebar-storage-fill" id="sidebarStorageFill" style="height: 100%; background: linear-gradient(90deg, var(--teal), var(--accent)); width: 0%; transition: 0.5s;"></div>
                  </div>
                </div>
                <a href="profile.html" class="sidebar-upgrade-btn" style="display: flex; align-items: center; justify-content: center; gap: 6px; margin: 0 16px 8px; padding: 8px; background: rgba(124,106,255,0.1); border: 1px solid rgba(124,106,255,0.25); border-radius: 8px; color: var(--accent); font-size: 0.8rem; font-weight: 700; text-decoration: none; text-align: center; transition: 0.2s;">
                  <span>👑</span> Upgrade Storage
                </a>
                <a href="contact.html" class="sidebar-support">
                  <span class="sidebar-icon">💬</span><span>Help &amp; Support</span>
                </a>
                <div class="sidebar-user">
                  <div class="sidebar-avatar">
                    <img src="${avatarUrl}" alt="${displayName}" onerror="this.style.display='none'; this.parentNode.textContent='${initial}';">
                  </div>
                  <div class="sidebar-user-info">
                    <span class="sidebar-user-name">${displayName}</span>
                    <span class="sidebar-user-email">${user.email}</span>
                  </div>
                </div>
                <button class="sidebar-logout" id="sidebarLogoutBtn">
                  <span class="sidebar-icon">🚪</span><span>Log Out</span>
                </button>
              </div>
            `;

            document.body.insertBefore(sidebar, document.body.firstChild);

            // Fetch storage stats dynamically to fill the bar
            if (this.client) {
                this.client
                  .from('profiles')
                  .select('storage_used, storage_limit')
                  .eq('id', user.id)
                  .single()
                  .then(({ data: profile }) => {
                      if (profile) {
                          const used = profile.storage_used;
                          const limit = profile.storage_limit;
                          const pct = Math.min(((used / limit) * 100), 100);
                          const fill = document.getElementById('sidebarStorageFill');
                          const text = document.getElementById('sidebarStorageUsed');
                          if (fill) fill.style.width = pct + '%';
                          if (text) {
                              let usedStr;
                              if (used < 1024) usedStr = used + ' B';
                              else if (used < 1048576) usedStr = (used / 1024).toFixed(1) + ' KB';
                              else usedStr = (used / 1048576).toFixed(1) + ' MB';
                              text.textContent = `${usedStr} / ${(limit / (1024 * 1024)).toFixed(0)} MB`;
                          }
                      }
                  }).catch(e => console.warn('[Sidebar] storage fetch failed:', e));
            }

            // Bind logout
            document.getElementById('sidebarLogoutBtn')?.addEventListener('click', async () => {
                await this.signOut();
            });

            // Mobile toggle logic
            const toggleSidebar = (open) => {
                sidebar.classList.toggle('is-open', open);
                overlay.classList.toggle('is-visible', open);
                hamburger.setAttribute('aria-expanded', open);
            };
            hamburger.addEventListener('click', () => toggleSidebar(true));
            document.getElementById('sidebarClose')?.addEventListener('click', () => toggleSidebar(false));
            overlay.addEventListener('click', () => toggleSidebar(false));

            // Close sidebar on link click
            sidebar.querySelectorAll('.sidebar-link, .sidebar-support').forEach(link => {
                link.addEventListener('click', () => {
                    toggleSidebar(false);
                });
            });
        },

        _injectGuestNavbar() {
            document.body.classList.add('has-navbar');

            const nav = document.createElement('nav');
            nav.className = 'nav-bar';

            nav.innerHTML = `
              <div class="nav-container">
                <a href="index.html" class="nav-logo">
                  <span class="logo-dot"></span> Codec64
                </a>
                <div class="nav-links">
                  <a href="index.html" class="nav-link">Home</a>
                  <a href="app.html" class="nav-link">App</a>
                  <a href="app.html#howItWorksView" class="nav-link">Guide</a>
                </div>
                <div class="nav-auth">
                  <a href="contact.html" class="nav-support-btn" aria-label="Help and Support">💬 Help &amp; Support</a>
                  <a href="login.html" class="btn-login-link">Log In</a>
                  <a href="signup.html" class="btn btn-teal btn-sm">Sign Up</a>
                </div>
              </div>
            `;

            document.body.insertBefore(nav, document.body.firstChild);
        },

        // Update nav authentication states dynamically
        // NOTE: This now ALWAYS waits for config to resolve first,
        //       eliminating the race condition that allowed unauthenticated bypass.
        async updateNavAuth() {
            // Wait for config to be fully resolved (env.js, fetch, or fallback)
            await window.supabaseConfigPromise;

            // Now init Supabase client with the resolved config
            initSupabase();

            const session = await this.getSession();
            
            // Inject navbar if not already there
            this.injectNavbar(session);

            const filename = getPageName();

            // Redirection Rules
            if (session) {
                // If user is logged in and visits login.html or signup.html, redirect them to profile.html
                if (filename === 'login.html' || filename === 'signup.html') {
                    window.location.href = 'dashboard.html';
                }
            } else {
                // If user is not logged in, ALWAYS redirect protected pages to login.
                if (filename === 'dashboard.html' || filename === 'profile.html') {
                    window.location.href = 'login.html?message=Please%20log%20in%20to%20view%20your%20cabinet.';
                } else if (filename === 'app.html') {
                    const hash = window.location.hash;
                    // Check if attempting to decode or video-encode
                    if (hash === '#decodeView') {
                        window.location.href = 'login.html?message=Please%20log%20in%20to%20decode%20and%20restore%20images.';
                    } else if (hash === '#videoEncodeView') {
                        window.location.href = 'login.html?message=Please%20log%20in%20to%20encode%20videos.';
                    } else if (hash === '#encodeView') {
                        // Check if they exceeded 2 free image encodings
                        const count = parseInt(localStorage.getItem('codec64_guest_encode_count') || '0', 10);
                        if (count >= 2) {
                            window.location.href = 'signup.html?message=You%20have%20reached%20the%20limit%20of%202%20free%20encodings%20without%20an%20account.%20Please%20sign%20up%20to%20continue.';
                        }
                    }
                }
            }
        }
    };

    // Export Auth globally
    window.Auth = Auth;

    // Wait for config.js to finish loading credentials (async fetch),
    // then initialize Supabase and run auth checks.
    async function boot() {
        // Await the config promise — this guarantees config has resolved
        // before we perform any auth checks or redirects.
        await window.supabaseConfigPromise;
        initSupabase();
        Auth.updateNavAuth();
        
        window.addEventListener('hashchange', () => {
            const filename = getPageName();
            if (filename === 'app.html') {
                Auth.updateNavAuth();
            }
        });
    }

    // Boot on DOM ready (or immediately if DOM already loaded)
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
