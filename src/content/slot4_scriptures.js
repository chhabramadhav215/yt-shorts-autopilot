import { buildMythologySlotContent } from './mythology_topics.js';

/**
 * Generates a tight 20-30s scripture-accurate Hindu mythology story from data/topics.json,
 * strictly skipping all topics recorded in data/posted_log.json.
 */
export async function generateSlot4Content(customTopic = null) {
  return buildMythologySlotContent({ slot: 'slot4', customTopic });
}
