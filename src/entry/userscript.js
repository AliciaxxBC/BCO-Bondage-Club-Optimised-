/**
 * BCO userscript entry point.
 *
 * Violentmonkey injects dist/bco.user.js at document-end with @grant none, so
 * this code runs in the game page. The game scripts and its bundled Mod SDK
 * (window.bcModSdk) have loaded by then. startBco waits for the chat functions
 * if they are not ready yet, registers BCO once, activates every optimisation
 * module, and never throws or alerts.
 */
import { startBco } from '../core/bootstrap.js';
import { chatModules } from '../optimisations/chat/index.js';
import { memoryModules } from '../optimisations/memory/index.js';
import { renderingModules } from '../optimisations/rendering/index.js';
import { runtimeModules } from '../optimisations/runtime/index.js';
import { networkingModules } from '../optimisations/networking/index.js';
import { menuCacheModules } from '../optimisations/menus/index.js';
import { menuPreloadModules } from '../optimisations/preload/index.js';

// Predictive preview-image warm-up is intentionally not registered in
// production since v1.5.1. Genuine-idle preview loads call the game's
// ImageCache, which marks characters wearing those assets MustDraw = true and
// forces extra redraws during play. The warmup/images modules and their tests
// remain in the repository as an optional, disabled experiment.
const modules = [
  ...chatModules,
  ...memoryModules,
  ...renderingModules,
  ...runtimeModules,
  ...networkingModules,
  ...menuCacheModules,
  ...menuPreloadModules,
];

// startBco handles every error internally and never rejects.
void startBco({ modules });
