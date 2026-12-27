import { createRenderingModule } from './input-resize.js';
import { renderingTextModules } from './text-wrap.js';

export {
  createInputResizeCoalescer,
  createRenderingModule,
} from './input-resize.js';
export {
  createTextWrapCache,
  createKeyedTextWrapCache,
  createKeyedWrapSizeCache,
  createTextWrapController,
  createWrapSizeController,
  createRenderingTextModule,
  renderingTextModules,
  TEXT_WRAP_PRIORITY,
  TEXT_WRAP_TARGET,
  TEXT_WRAP_SIZE_PRIORITY,
  TEXT_WRAP_SIZE_TARGET,
} from './text-wrap.js';

/**
 * Rendering optimisation modules in startup order:
 * 1. `rendering` - chat input resize coalescing.
 * 2. `rendering-text` - bounded fragmentText and GetWrapTextSize caches.
 */
export const renderingModules = [createRenderingModule(), ...renderingTextModules];
