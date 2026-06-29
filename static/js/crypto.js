/**
 * crypto.js — Client-side AES-GCM-256 encryption via Web Crypto API
 *
 * v2 SECURITY FIX: PBKDF2 now uses a cryptographically random 16-byte salt
 * per encryption. The salt is stored in the encrypted payload alongside iv
 * and data. Decryption is backward-compatible — if the payload has no `salt`
 * field (v1 files), we fall back to the legacy hardcoded salt.
 *
 * Secure-context guard: crypto.subtle is undefined on HTTP or in restricted
 * iframes. We surface a clear error so the UI can catch and display it.
 */

// Legacy salt used by v1 encrypted files (before random salt was added).
// Kept only for backward-compatible decryption of old payloads.
const LEGACY_SALT_STRING = 'codec64-secure-salt';

if (!window.crypto?.subtle) {
    const msg = 'Encryption requires a secure context (HTTPS). ' +
      'Password-protected encoding is not available on this connection.';
    window.encryptData = async () => { throw new Error(msg); };
    window.decryptData = async () => { throw new Error(msg); };
  } else {

  // ── Key derivation ────────────────────────────────────────────────────────────
  // @param {string}     password  — user-supplied password
  // @param {Uint8Array} salt      — 16-byte random salt (v2) or encoded legacy string (v1)
  async function getKey(password, salt) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(password),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: salt,
        iterations: 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  // ── Encrypt ───────────────────────────────────────────────────────────────────
  // Returns { salt: number[], iv: number[], data: number[] }
  // The salt is random per encryption — two identical passwords produce
  // different keys, preventing rainbow-table and cross-user attacks.
  window.encryptData = async function encryptData(plaintext, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key  = await getKey(password, salt);
    const iv   = crypto.getRandomValues(new Uint8Array(12));
    const enc  = new TextEncoder();
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      enc.encode(plaintext)
    );
    return {
      salt: Array.from(salt),
      iv:   Array.from(iv),
      data: Array.from(new Uint8Array(encrypted))
    };
  };

  // ── Decrypt ───────────────────────────────────────────────────────────────────
  // Backward-compatible: if encryptedObj has no `salt` field, the legacy
  // hardcoded salt is used so that v1-encrypted files can still be decrypted.
  window.decryptData = async function decryptData(encryptedObj, password) {
    let salt;
    if (encryptedObj.salt && encryptedObj.salt.length > 0) {
      // v2 — random salt stored in payload
      salt = new Uint8Array(encryptedObj.salt);
    } else {
      // v1 — legacy hardcoded salt
      salt = new TextEncoder().encode(LEGACY_SALT_STRING);
    }
    const key  = await getKey(password, salt);
    const iv   = new Uint8Array(encryptedObj.iv);
    const data = new Uint8Array(encryptedObj.data);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      data
    );
    return new TextDecoder().decode(decrypted);
  };

  } // end secure-context else block