/**
 * cloudSave.js
 *
 * Handles uploading encoded carrier PNG files directly to the user's
 * Supabase cloud cabinet (Supabase Storage + saved_codes table).
 *
 * Exposed functions (called from app.html inline scripts):
 *   doSaveToCloud(cardElement)   — saves current image carrier (state.pngBlob)
 *   saveVideoToCloud(btnElement) — saves current video carrier (videoState.carrierBlob)
 */

// ── Shared upload helper ───────────────────────────────────────────────────────
/**
 * Uploads a Blob to Supabase Storage and inserts a metadata row.
 *
 * @param {object}  opts
 * @param {Blob}    opts.blob         — The carrier PNG blob
 * @param {string}  opts.fileName     — Original file name for display (e.g. "myvideo.mp4")
 * @param {string}  opts.payloadType  — 'image' | 'video'
 * @param {HTMLElement} opts.badgeEl  — Badge element to show progress messages
 * @param {Function} opts.onSuccess   — Called with signed storage path on success
 * @param {Function} opts.onError     — Called with error message string on failure
 */
async function _uploadCarrierToCloud({ blob, fileName, payloadType, originalMime, badgeEl, onSuccess, onError }) {
  if (!window.Auth || !window.Auth.isConfigured()) {
    onError('Supabase is not configured.');
    return;
  }

  const session = await window.Auth.getSession();
  if (!session) {
    onError('You must be logged in to save to cloud.');
    // Redirect to login if not authenticated
    setTimeout(() => { window.location.href = 'login.html'; }, 1500);
    return;
  }

  const client = window.Auth.client;
  const userId = session.user.id;

  // Create a unique storage path: userId/timestamp-filename.png
  const safeName = fileName.replace(/[^a-z0-9._-]/gi, '_');
  const storagePath = `${userId}/${Date.now()}-${safeName}.png`;

  try {
    // ── Step 1: Upload blob to Supabase Storage bucket 'carriers' ──────────────
    if (badgeEl) badgeEl.textContent = '☁ Uploading…';

    const { error: uploadError } = await client.storage
      .from('carriers')
      .upload(storagePath, blob, {
        contentType: 'image/png',
        upsert: false
      });

    if (uploadError) throw uploadError;

    // ── Step 2: Insert metadata row into saved_codes ───────────────────────────
    if (badgeEl) badgeEl.textContent = '📝 Saving metadata…';

    const { error: dbError } = await client
      .from('saved_codes')
      .insert({
        user_id:      userId,
        file_name:    safeName,
        storage_path: storagePath,
        file_size:    blob.size,
        payload_type: payloadType,
        original_mime: originalMime,
      });

    if (dbError) throw dbError;

    // ── Step 3: Update profiles.storage_used (best-effort, may not exist yet) ─
    try {
      // Use an RPC or a direct update. The trigger in supabase_schema.sql
      // handles this automatically via `update_storage_on_insert`, so we
      // don't need to do it here manually. But we'll try a direct upsert
      // as a fallback in case the trigger wasn't applied.
      await client.rpc('increment_storage_used', {
        p_user_id: userId,
        p_bytes:   blob.size
      }).catch(() => { /* trigger handles it — ignore RPC error */ });
    } catch (_) {
      // Non-critical — dashboard quota will just not update until refresh
    }

    onSuccess(storagePath);
  } catch (err) {
    console.error('[CloudSave] Upload error:', err);
    onError(err.message || 'Upload failed.');
  }
}

// ── doSaveToCloud — Image carrier (state.pngBlob from encoder.js) ──────────────
/**
 * Called when the user clicks "☁️ Save to Cloud" in the image encode view.
 * @param {HTMLElement} card — The action card element (.ac)
 */
async function doSaveToCloud(card) {
  if (!state.pngBlob) {
    showToast('Build the PNG first (click "Download as File").', true);
    return;
  }

  const badgeEl = document.getElementById('cloudBadge');
  card.style.pointerEvents = 'none';

  // Use uploaded image filename if available, else generic name
  const imageObj = (typeof uploadedImage !== 'undefined') ? uploadedImage : null;
  const originalName = (imageObj && imageObj.name)
    ? imageObj.name.replace(/\.[^.]+$/, '')
    : 'codec64-image';
  const originalMime = (imageObj && imageObj.type)
    ? imageObj.type
    : 'image/png';

  await _uploadCarrierToCloud({
    blob:        state.pngBlob,
    fileName:    originalName,
    payloadType: 'image',
    originalMime,
    badgeEl,
    onSuccess: (path) => {
      card.classList.add('done');
      if (badgeEl) badgeEl.textContent = '✓ Saved to Cloud!';
      showToast('Carrier saved to your cloud cabinet!');
      announce('Image carrier saved to cloud cabinet.');

      if (typeof trackEvent === 'function') {
        trackEvent('cloud_save_image', 'Action', 'Cloud Save');
      }
    },
    onError: (msg) => {
      if (badgeEl) badgeEl.textContent = '⚠ Upload failed';
      showToast('Cloud save failed: ' + msg, true);
      card.style.pointerEvents = '';
    }
  });

  card.style.pointerEvents = '';
}

// ── saveVideoToCloud — Video carrier (videoState.carrierBlob from videoEncoder.js) ──
/**
 * Called when the user clicks "☁️ Save to Cloud" in the video encode view.
 * @param {HTMLElement} btn — The button element
 */
async function saveVideoToCloud(btn) {
  if (!videoState || !videoState.carrierBlob) {
    showToast('No encoded video carrier found. Encode a video first.', true);
    return;
  }

  btn.disabled = true;
  btn.textContent = '☁ Uploading…';

  const originalName = (videoState.file && videoState.file.name)
    ? videoState.file.name.replace(/\.[^.]+$/, '')
    : 'codec64-video';
  const originalMime = (videoState.file && videoState.file.type)
    ? videoState.file.type
    : 'video/mp4';

  await _uploadCarrierToCloud({
    blob:        videoState.carrierBlob,
    fileName:    originalName,
    payloadType: 'video',
    originalMime,
    badgeEl:     null,
    onSuccess: (path) => {
      btn.textContent = '✓ Saved!';
      btn.style.borderColor = 'var(--teal)';
      btn.style.color = 'var(--teal)';
      showToast('Video carrier saved to your cloud cabinet!');
      announce('Video carrier saved to cloud cabinet.');

      if (typeof trackEvent === 'function') {
        trackEvent('cloud_save_video', 'Action', 'Cloud Save Video');
      }
    },
    onError: (msg) => {
      btn.disabled = false;
      btn.textContent = '☁️ Save to Cloud';
      showToast('Cloud save failed: ' + msg, true);
    }
  });
}
