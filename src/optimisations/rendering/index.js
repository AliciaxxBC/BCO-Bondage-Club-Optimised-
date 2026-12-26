import { createRenderingModule } from './input-resize.js';
import { renderingTextModules } from './text-wrap.js';

export {
  createInputResizeCoalescer,
  createRenderingModule,
} from './input-resize.js';
export {
  createTextWrapCache,
  createTextWrapController,
  createRenderingTextModule,
  renderingTextModules,
  TEXT_WRAP_PRIORITY,
  TEXT_WRAP_TARGET,
} from './text-wrap.js';

/**
 * Rendering optimisation modules in startup order:
 * 1. `rendering` - chat input resize coalescing.
 * 2. `rendering-text` - bounded fragmentText wrap cache.
 */
export const renderingModules = [createRenderingModule(), ...renderingTextModules];
