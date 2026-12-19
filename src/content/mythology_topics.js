import fs from 'fs';
import path from 'path';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import { isTopicAlreadyPosted } from '../utils/posted_log.js';
import {
  buildMetaMythologyCaption,
  buildYouTubeMythologyMetadata,
} from '../utils/text_utils.js';

const TOPICS_FILE = path.join(config.rootDir, 'data', 'topics.json');

export const MYTHOLOGY_STYLE_PROMPT =
  'Hindu devotional art in the style of Raja Ravi Varma, {scene}, no text, no modern objects, not Mughal, not Persian';

/**
 * Formats an AI image prompt strictly in Hindu devotional Raja Ravi Varma style.
 * @param {string} sceneDescription
 * @returns {string}
 */
export function buildDevotionalImagePrompt(sceneDescription = '') {
  const cleanScene = String(sceneDescription || '').trim().replace(/[,\s]+$/, '');
  return MYTHOLOGY_STYLE_PROMPT.replace('{scene}', cleanScene);
}

const CTA_WORD_DEVANAGARI = {
  Ram: 'राम',
  Krishna: 'कृष्ण',
  Shiv: 'शिव',
  Hanuman: 'हनुमान',
  Vishnu: 'विष्णु',
  Ganesh: 'गणेश',
  Devi: 'देवी',
  Dharma: 'धर्म',
};

const REALM_VISUAL_QUERIES = {
  rama: [
    'ayodhya sacred temple glowing lamps golden',
    'lord rama bow devotion divine aura',
    'sacred river ganga sunrise prayer',
    'ancient hindu temple bells aarti light',
    'spiritual forest hermitage peaceful sunlight',
    'golden palace ancient india heritage',
  ],
  hanuman: [
    'lord hanuman devotion temple golden light',
    'sacred mountain himalayas sunrise aura',
    'ancient temple diya lamps glowing prayer',
    'orange sindoor sacred hindu shrine',
    'peaceful temple courtyard bells evening',
    'divine sky clouds golden sunbeams',
  ],
  krishna: [
    'lord krishna vrindavan flute golden aura',
    'sacred yamuna river evening lamps',
    'dwarka temple architecture divine light',
    'lotus flower blooming sacred pond',
    'peacock feather golden divine glow',
    'ancient temple evening aarti diya',
  ],
  mahabharata: [
    'kurukshetra golden chariot sunset aura',
    'ancient indian temple stone pillars',
    'sacred fire yajna havan glowing flames',
    'bhagavad gita manuscript golden light',
    'royal ancient palace courtyard twilight',
    'divine sunrise over sacred river',
  ],
  shiva: [
    'lord shiva kailash mountain snow aura',
    'sacred shiva lingam temple lamps',
    'kedarnath temple himalayas mist morning',
    'rudraksha om namah shivaya prayer light',
    'ganga river aarti flames night',
    'ancient stone shiva shrine incense',
  ],
  vishnu: [
    'lord vishnu vaikuntha golden lotus aura',
    'sacred ocean waves cosmic twilight',
    'golden temple sanctum glowing lamps',
    'tulsi sacred plant morning sunlight',
    'ancient vishnu temple carving gold',
    'peaceful river ganga morning mist',
  ],
  ganesha: [
    'lord ganesha temple sanctum glowing diya',
    'sacred flower garlands temple offering',
    'modak traditional hindu pooja lamps',
    'ancient carved stone temple gold light',
    'festive temple bells evening aarti',
    'spiritual prayer incense smoke glow',
  ],
  universal_sacred: [
    'ancient hindu temple golden sunrise',
    'sacred ganga aarti floating diyas',
    'himalayan ashram morning meditation mist',
    'sacred fire yajna ritual flames',
    'lotus blossoms serene temple pond',
    'indian scripture palm leaf manuscript',
  ],
};

/**
 * Loads all 60 curated Hindu mythology topics from data/topics.json.
 * @returns {Array<Object>}
 */
export function loadMythologyTopics() {
  if (!fs.existsSync(TOPICS_FILE)) {
    throw new Error(`Topics bank not found at ${TOPICS_FILE}`);
  }
  const raw = fs.readFileSync(TOPICS_FILE, 'utf8');
  const topics = JSON.parse(raw);
  if (!Array.isArray(topics) || topics.length === 0) {
    throw new Error('data/topics.json is empty or invalid.');
  }
  return topics;
}

/**
 * Selects the next unposted Hindu mythology story from data/topics.json,
 * strictly excluding all topic_ids and titles present in data/posted_log.json.
 * @param {Object} [options]
 * @param {string} [options.slot='slot4']
 * @param {string|null} [options.customTopic=null]
 * @returns {Object}
 */
export function selectNextUnpostedTopic({ slot = 'slot4', customTopic = null } = {}) {
  const allTopics = loadMythologyTopics();
  const unposted = allTopics.filter(
    (t) => !isTopicAlreadyPosted(t.topic_id, t.title) && !isTopicAlreadyPosted(t.topic_id, t.hook)
  );

  logger.info(`[Mythology Bank] ${unposted.length}/${allTopics.length} unique stories remaining unposted.`);

  if (unposted.length === 0) {
    throw new Error(
      'All topics in data/topics.json have already been posted in data/posted_log.json! Add fresh stories to continue.'
    );
  }

  // Optional custom topic keyword match
  if (customTopic) {
    const q = String(customTopic).trim().toLowerCase();
    const matched = unposted.filter(
      (t) =>
        t.topic_id.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        t.hook.toLowerCase().includes(q) ||
        t.source_scripture.toLowerCase().includes(q)
    );
    if (matched.length > 0) {
      return matched[0];
    }
    logger.warn(`[Mythology Bank] No unposted topic matched "${customTopic}"; selecting next queued unposted story.`);
  }

  // Slot preference: slot2 prioritizes Bhakti / Purana tales; slot4 prioritizes Ramayana / Mahabharata / Gita
  if (slot === 'slot2') {
    const bhaktiOrPurana = unposted.filter(
      (t) => t.topic_id.startsWith('bhakti_') || t.topic_id.startsWith('purana_') || t.topic_id.startsWith('upanishad_')
    );
    if (bhaktiOrPurana.length > 0) return bhaktiOrPurana[0];
  } else {
    const epicOrPurana = unposted.filter(
      (t) => t.topic_id.startsWith('ramayana_') || t.topic_id.startsWith('mahabharata_') || t.topic_id.startsWith('gita_')
    );
    if (epicOrPurana.length > 0) return epicOrPurana[0];
  }

  return unposted[0];
}

/**
 * Generates full 20-30s high-retention content object from a data/topics.json entry.
 */
export function buildMythologySlotContent({ slot = 'slot4', customTopic = null } = {}) {
  const topic = selectNextUnpostedTopic({ slot, customTopic });
  const ctaWord = String(topic.cta_word || 'Ram').trim();
  const ctaDevanagari = CTA_WORD_DEVANAGARI[ctaWord] || ctaWord;

  // 0-2s Hook + 2-22s 4-line Scripture Story + Last 3s One-Word CTA
  const hookHindi = String(topic.hook_hindi || '').trim();
  const storyHindiLines = Array.isArray(topic.story_lines_hindi) ? topic.story_lines_hindi : [];
  const storyEnglishLines = Array.isArray(topic.story_lines_english) ? topic.story_lines_english : [];
  const ctaHindi = `पसंद आए तो कमेंट में '${ctaDevanagari}' लिखो!`;
  const ctaEnglish = `IF YOU LIKED THIS, COMMENT '${ctaWord.toUpperCase()}'`;

  const formattedSegments = [
    {
      hindi: hookHindi,
      english: topic.hook,
    },
    ...storyHindiLines.map((hLine, idx) => ({
      hindi: String(hLine).trim(),
      english: String(storyEnglishLines[idx] || hLine).trim(),
    })),
    {
      hindi: ctaHindi,
      english: ctaEnglish,
    },
  ];

  const voiceScript = formattedSegments.map((s) => s.hindi).join(' ');
  const subtitleText = formattedSegments.map((s) => s.english).join(' ');

  const realm = topic.deity_realm || 'universal_sacred';
  const visualSceneQueries = REALM_VISUAL_QUERIES[realm] || REALM_VISUAL_QUERIES.universal_sacred;

  const scenePrompts = (Array.isArray(topic.scene_prompts) ? topic.scene_prompts : []).map((sp, idx) => ({
    scene: sp.scene || idx + 1,
    prompt: sp.prompt,
    fullPrompt: buildDevotionalImagePrompt(sp.prompt),
    wikimediaQuery: sp.wikimedia_query || `${topic.title} Raja Ravi Varma painting`,
  }));

  // Meta (Instagram & Facebook) 4-line caption
  const metaCaption = buildMetaMythologyCaption({
    hook: topic.hook,
    moral: topic.moral,
    sourceScripture: topic.source_scripture,
    ctaWord,
    hashtags: topic.hashtags || [],
    slot,
  });

  // YouTube metadata (ready when ENABLE_YOUTUBE_UPLOAD=true)
  const ytMeta = buildYouTubeMythologyMetadata({
    hook: topic.hook,
    moral: topic.moral,
    sourceScripture: topic.source_scripture,
    ctaWord,
  });

  const bgMusicFile = slot === 'slot2' ? 'devotional.mp3' : 'scriptures.mp3';
  const bgMusicPath = path.join(config.assetsDir, 'audio', bgMusicFile);

  logger.info(`[Mythology Content] Selected [${topic.topic_id}] (${topic.source_scripture})`);

  return {
    slot,
    slotName: 'Hindu Mythology & Sanatan Stories (Ramayana, Mahabharata, Puranas)',
    topic_id: topic.topic_id,
    title: topic.title,
    hook: topic.hook,
    headline: topic.hook,
    moral: topic.moral,
    source_scripture: topic.source_scripture,
    cta_word: ctaWord,
    characters: Array.isArray(topic.characters) ? topic.characters : [],
    searchTerms: Array.isArray(topic.search_terms) ? topic.search_terms : [],
    deity: realm,
    epic: topic.source_scripture,
    epicBadge: String(topic.source_scripture || 'SANATAN DHARMA').toUpperCase().slice(0, 32),
    description: metaCaption,
    metaCaption,
    youtubeTitle: ytMeta.title,
    youtubeDescription: ytMeta.description,
    captionHook: topic.hook,
    hashtags: topic.hashtags || [],
    voiceScript,
    subtitleText,
    englishSubtitles: subtitleText,
    segments: formattedSegments,
    introDuration: 0,
    isDualAudio: false,
    bgMusicPath,
    visualQuery: visualSceneQueries[0],
    secondaryQuery: visualSceneQueries[1],
    altQueries: visualSceneQueries.slice(2),
    visualSceneQueries,
    scenePrompts,
    clipPath: null,
    voice: config.voices[slot] || 'hi-IN-MadhurNeural',
    pitch: '-1Hz',
    rate: '+16%',
    tags: (topic.hashtags || []).map((t) => t.replace(/^#+/, '').toLowerCase()),
    categoryId: '22',
  };
}
