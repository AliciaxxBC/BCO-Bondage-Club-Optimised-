/**
 * Chat optimisation modules.
 */
import { createChatRetentionModule } from './retention.js';

export { createMessageArchive } from './archive.js';
export {
  createChatRetention,
  createChatRetentionModule,
  countRenderedMessages,
} from './retention.js';

/** Modules owned by the chat optimisation area. */
export const chatModules = [createChatRetentionModule()];
