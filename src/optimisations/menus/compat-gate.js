/**
 * Addon-compatibility gate for menu-cache fast paths.
 *
 * The single implementation lives in `src/shared/addon-compat.js` so every
 * fast-path controller uses the same rules. Missing `ctx.compat` (standalone
 * unit tests/fake contexts) keeps the fast path; malformed or throwing gates
 * delegate to the normal hook chain.
 */
export { targetIsExclusive } from '../../shared/addon-compat.js';
