import { renderingTextModules } from './text-wrap.js';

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
 * Rendering optimisation modules in startup order.
 *
 * Production has only `rendering-text` (bounded fragmentText and
 * GetWrapTextSize caches). v1.6.1 removed the `ChatRoomChatInputChangeHandler`
 * hook: the base R135 handler already updates the input label and height
 * synchronously in the input event, and deferring it to an animation frame
 * delayed the visible update compared with vanilla.
 */
export const renderingModules = [...renderingTextModules];
