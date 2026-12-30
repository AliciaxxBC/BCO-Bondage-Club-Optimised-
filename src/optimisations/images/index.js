/**
 * BCO image warming helpers (v1.4, shared selection helpers from v1.5).
 *
 * The controller is consumed by the `warmup` module; it registers no hooks or
 * modules itself. `selectPreviewUrls` / `selectPreviewUrl` are shared with the
 * incremental idle selector so both use the same rules.
 */
export {
  IMAGE_WARM_CACHE_ID,
  createImageWarmController,
} from './image-warm.js';
export {
  isWarmablePreviewPath,
  selectPreviewUrl,
  selectPreviewUrls,
} from './preview-url.js';
