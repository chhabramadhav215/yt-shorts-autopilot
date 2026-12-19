import { buildMythologySlotContent } from './mythology_topics.js';

/**
 * Generates a tight 20-30s Hindu mythology / bhakti story from data/topics.json,
 * strictly skipping all topics recorded in data/posted_log.json.
 */
export async function generateSlot2Content(customTopic = null) {
  return buildMythologySlotContent({ slot: 'slot2', customTopic });
}
