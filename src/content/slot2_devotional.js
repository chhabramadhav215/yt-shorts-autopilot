import path from 'path';
import fs from 'fs';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import { getTodayOccasion } from './festival_calendar.js';
import {
  isStoryOnCooldown,
  recordUsedStory,
  getRecentTopicsForSlot,
  isTopicRecentlyPublished,
} from '../utils/publish_history.js';
import { generateGeminiJson } from '../utils/gemini_client.js';
import { formatHighDiscoveryCaption, getFocusedSlotHashtags } from '../utils/text_utils.js';

/**
 * Expansive pool of authentic Vedic / Puranic episodes for high-retention 25-35s storytelling.
 * Each seed delivers a 0-2s scroll-stopper hook, crisp turning point, and a 2-option comment trigger.
 */
const VEDIC_EPISODE_SEEDS = [
  {
    id: 'karna_golden_tooth_test',
    deity: 'Lord Krishna & Karna',
    headline: 'DYING KARNA PASSED KRISHNA TEST!',
    hook: 'कुरुक्षेत्र में मरणासन्न कर्ण से श्री कृष्ण ने अचानक ऐसा दान क्यों मांगा?',
    hookEnglish: 'Why did Lord Krishna ask dying Karna for charity on the Kurukshetra battlefield?',
    storyHindi: 'ब्राह्मण वेश में कृष्ण ने जब सोना मांगा, तो घायल कर्ण ने पत्थर से अपना सोने का दांत तोड़कर दे दिया। यह देखकर स्वयं नारायण भी नतमस्तक हो गए।',
    storyEnglish: 'When Krishna in brahmin guise asked for gold, dying Karna broke his own gold tooth with a stone, leaving even Lord Narayana amazed.',
    lesson: 'बताइए—बड़ा दान धन से होता है या भाव से? कमेंट में एक या दो लिखें!',
    lessonEnglish: 'Tell us—is true charity measured by wealth or pure intent? Comment 1 or 2!',
    captionHook: 'Why did Lord Krishna test dying Karna on the battlefield of Kurukshetra? 🕉️',
    commentQuestion: 'Bada daan dhan se hota hai ya bhaav se — 1 ya 2? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#LordKrishna', '#Mahabharata', '#HinduMythology', '#BhaktiStories'],
    visuals: ['karna kurukshetra battlefield sunset golden armor', 'lord krishna disguised as brahmin blessing', 'dying warrior giving golden tooth charity', 'sacred battlefield divine light mahabharata'],
  },
  {
    id: 'sudama_third_morsel',
    deity: 'Lord Krishna & Sudama',
    headline: 'WHY RUKMINI STOPPED KRISHNA?!',
    hook: 'सुदामा के चावल खाते समय माता रुक्मिणी ने श्री कृष्ण का हाथ क्यों रोका?',
    hookEnglish: 'Why did Goddess Rukmini stop Lord Krishna while eating Sudama dry rice?',
    storyHindi: 'दो मुट्ठी चावल खाकर ही कृष्ण ने सुदामा को स्वर्ग और पृथ्वी का वैभव दे दिया। तीसरी मुट्ठी पर रुक्मिणी बोलीं—प्रभु, वरना तीनों लोक सुदामा के हो जाएंगे!',
    storyEnglish: 'With just two handfuls of rice, Krishna granted earth and heaven! Before the third, Rukmini held his hand—lest all three worlds pass to Sudama.',
    lesson: 'क्या सच्ची मित्रता आज भी ऐसी हो सकती है? कमेंट में हां या ना लिखें!',
    lessonEnglish: 'Can pure selfless friendship still exist today? Comment YES or NO!',
    captionHook: 'Why did Goddess Rukmini stop Lord Krishna at the third handful of Sudama rice? 🌸',
    commentQuestion: 'Kya aaj bhi Sudama aur Krishna jaisi sachchi dosti ho sakti hai? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#LordKrishna', '#Sudama', '#HinduMythology', '#BhaktiStories'],
    visuals: ['sudama poor brahmin holding dry rice cloth', 'lord krishna welcoming humble friend dwarka palace', 'mata rukmini holding krishna hand divine smile', 'dwarka golden palace glowing lamps holy darshan'],
  },
  {
    id: 'bhrigu_testing_trinity',
    deity: 'Lord Vishnu & Sage Bhrigu',
    headline: 'SAGE KICKED LORD VISHNU CHEST!',
    hook: 'जब ऋषि भृगु ने भगवान विष्णु की छाती पर लात मारी, तो बैकुंठ में क्या हुआ?',
    hookEnglish: 'When Sage Bhrigu kicked Lord Vishnu on the chest, what shocked the entire universe?',
    storyHindi: 'त्रिदेवों की परीक्षा लेने आए ऋषि के प्रहार पर भी विष्णु क्रोधित नहीं हुए, बल्कि उनके चरण दबाकर पूछा—मुनिवर, मेरे कठोर वक्ष से आपके कोमल पैर में चोट तो नहीं लगी?',
    storyEnglish: 'Testing the Trinity, Bhrigu struck Vishnu chest—yet Narayana gently pressed his foot asking, Sage, did my hard chest hurt your tender foot?',
    lesson: 'महानता किसमें है—क्रोध दिखाने में या क्षमा करने में? कमेंट में बताएं!',
    lessonEnglish: 'Where does real greatness lie—in anger or forgiveness? Share below!',
    captionHook: 'Lord Vishnu astonishing reaction when Sage Bhrigu tested the Trinity! 🕉️',
    commentQuestion: 'Asli mahaanta krodh mein hai ya kshama mein — 1 ya 2? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#LordVishnu', '#HinduMythology', '#VedicWisdom', '#BhaktiStories'],
    visuals: ['sage bhrigu entering vaikuntha golden gates', 'lord vishnu resting on sheshnag divine aura', 'sage bhrigu realizing humility divine grace', 'sacred vaikuntha realm lotus flowers cosmic light'],
  },
  {
    id: 'nachiketa_three_boons',
    deity: 'Lord Yama & Nachiketa',
    headline: '12-YEAR-OLD REJECTED GOLD FROM YAMA!',
    hook: 'सिर्फ बारह साल के बालक ने यमराज का दिया सोने का साम्राज्य क्यों ठुकरा दिया?',
    hookEnglish: 'Why did a 12-year-old boy reject vast kingdoms of gold from the Lord of Death?',
    storyHindi: 'मृत्यु के देवता यम ने नचिकेता को अपार धन, लंबी उम्र और स्वर्ग के सुख दिए। पर बालक अडिग रहा—बोला, मुझे सिर्फ आत्मा और मृत्यु के बाद का सत्य बताइए!',
    storyEnglish: 'Yama offered Nachiketa endless gold, long life, and celestial bliss. Yet the fearless boy replied—give me only the eternal secret of the soul!',
    lesson: 'अगर यमराज आपको एक वरदान दें—तो आप धन चुनेंगे या ज्ञान? कमेंट करें!',
    lessonEnglish: 'If Yama offered one boon—would you pick wealth or wisdom? Comment below!',
    captionHook: 'When 12-year-old Nachiketa stood fearless before Lord Yama and refused gold! 🔱',
    commentQuestion: 'Agar aapko ek vardaan mile toh aap Dhan chunte ya Gyaan? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#Upanishads', '#Nachiketa', '#HinduMythology', '#VedicWisdom'],
    visuals: ['young ascetic nachiketa fearless glowing tilak', 'lord yama imposing throne staff of justice', 'golden chariot illusion rejected by yogi', 'spiritual atman glowing cosmic divine sphere'],
  },
  {
    id: 'shabari_tasted_berries',
    deity: 'Lord Rama & Shabari',
    headline: 'WHY SHRI RAM ATE TASTED BERRIES?',
    hook: 'लक्ष्मण जी देखते रह गए, पर प्रभु श्री राम ने शबरी के जूठे बेर क्यों खाए?',
    hookEnglish: 'Why did Lord Rama joyfully eat half-tasted berries while Lakshmana watched in awe?',
    storyHindi: 'माता शबरी को डर था कि प्रभु को कोई खट्टा बेर न मिले, इसलिए उन्होंने हर बेर खुद चखकर मीठे फल बचाए। राम ने उनके निस्वार्थ प्रेम को अश्रुओं के साथ स्वीकार किया।',
    storyEnglish: 'Fearing a single sour fruit might reach Rama, Shabari tasted every berry herself—and the Lord ate them with tears honoring her pure devotion.',
    lesson: 'भगवान को क्या प्रिय है—महंगा चढ़ावा या सच्ची भक्ति? कमेंट में जय श्री राम लिखें!',
    lessonEnglish: 'What touches God more—grand offerings or pure devotion? Comment Jai Shri Ram!',
    captionHook: 'The heartwarming reason Lord Rama ate Mother Shabari pre-tasted berries! 🏹',
    commentQuestion: 'Bhagwan ko kya sabse zyada priya hai — chadhava ya sachcha prem? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#Ramayana', '#JaiShriRam', '#HinduMythology', '#BhaktiStories'],
    visuals: ['elderly devotee shabari forest hermitage smiling', 'lord rama lakshmana accepting forest berries joy', 'sacred dandakaranya forest golden sunlight', 'lord rama blessing shabari tears of joy'],
  },
  {
    id: 'markandeya_maha_mrityunjaya',
    deity: 'Lord Shiva & Sage Markandeya',
    headline: 'MAHADEV STOPPED YAMA FOR DEVOTEE!',
    hook: 'जब यमराज बालक मार्कंडेय के प्राण लेने आए, तो शिवलिंग से क्या प्रकट हुआ?',
    hookEnglish: 'When Death came for young Markandeya, what burst out of the Shiva Lingam?',
    storyHindi: 'सोलह साल की उम्र में यमराज ने जैसे ही मृत्यु का पाश फेंका, मार्कंडेय शिवलिंग से लिपट गए। तभी त्रिशूल लेकर साक्षात महादेव प्रकट हुए और काल को भी रोक दिया!',
    storyEnglish: 'As Yama cast his deadly noose on 16-year-old Markandeya, he clung to the Shiva Lingam—and Mahadev emerged with his Trident to conquer death itself!',
    lesson: 'क्या सच्ची भक्ति काल को भी बदल सकती है? कमेंट में हर हर महादेव लिखें!',
    lessonEnglish: 'Can pure devotion conquer even fate and time? Comment Har Har Mahadev!',
    captionHook: 'When Yama arrived to claim Sage Markandeya—and Mahadev emerged from the Shivling! 🔱',
    commentQuestion: 'Kya sachchi bhakti bhagya bhi badal sakti hai? Comment mein Har Har Mahadev likho 👇',
    hashtags: ['#SanatanDharma', '#HarHarMahadev', '#LordShiva', '#HinduMythology', '#ShivKatha'],
    visuals: ['youth sage markandeya embracing shiva lingam', 'lord shiva appearing from glowing lingam trishul', 'sacred om namah shivaya glowing mantra smoke', 'lord yama offering prostration to mahadev'],
  },
  {
    id: 'prahlada_pillar_avatar',
    deity: 'Lord Narasimha & Prahlada',
    headline: 'WHERE IS YOUR GOD? PILLAR BROKE!',
    hook: 'हिरण्यकश्यप ने पूछा—कहां है तेरा भगवान? और खंभे से जो निकला उसने होश उड़ा दिए!',
    hookEnglish: 'Where is your God? The tyrant struck the pillar—and what emerged stunned the cosmos!',
    storyHindi: 'जब दैत्यराज ने प्रह्लाद को मारने के लिए पत्थर के खंभे पर गदा मारी, तो उसी क्षण भगवान नृसिंह गरजते हुए प्रकट हुए और सिद्ध किया कि ईश्वर हर कण में हैं।',
    storyEnglish: 'When the tyrant struck the stone pillar to kill little Prahlada, Lord Narasimha roared forth—proving the Divine protects devotees from every atom.',
    lesson: 'क्या संकट में विश्वास ही सबसे बड़ी शक्ति है? कमेंट में हां या जय नरसिंह लिखें!',
    lessonEnglish: 'Is faith our greatest shield in crisis? Comment YES below!',
    captionHook: 'When tyrant Hiranyakashipu struck the palace pillar and Lord Narasimha roared forth! 🕉️',
    commentQuestion: 'Kya mushkil waqt mein vishwas sabse badi taqat hai? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#LordVishnu', '#BhaktaPrahlad', '#HinduMythology', '#BhaktiStories'],
    visuals: ['young devotee prahlada serene folded hands', 'golden palace pillar cracking with blinding light', 'divine lord narasimha roaring halo of cosmic fire', 'sacred flower petals raining from heavens'],
  },
  {
    id: 'adi_shankaracharya_kanakadhara',
    deity: 'Mata Lakshmi & Adi Shankaracharya',
    headline: 'ONE DRY FRUIT BROUGHT RAIN OF GOLD!',
    hook: 'सिर्फ एक सूखे आंवले के दान से झोपड़ी में सोने की बारिश कैसे हो गई?',
    hookEnglish: 'How did donating one single dry fruit bring a rain of gold into a poor hut?',
    storyHindi: 'एक निर्धन महिला के पास देने को कुछ नहीं था, उसने अपना आखिरी सूखा आंवला बाल शंकराचार्य को दे दिया। द्रवित होकर उन्होंने कनकधारा स्तोत्र गाया और माता लक्ष्मी ने स्वर्ण वर्षा कर दी!',
    storyEnglish: 'Having nothing else, a poor mother gifted her only dry gooseberry to young Shankara. Moved, he chanted Kanakadhara—and Goddess Lakshmi rained golden fruits!',
    lesson: 'मदद करने के लिए अमीर होना जरूरी है या बड़ा दिल? कमेंट में 1 या 2 लिखें!',
    lessonEnglish: 'Does generosity require wealth or a kind heart? Comment 1 or 2!',
    captionHook: 'How one dry fruit donated with love brought Goddess Lakshmi golden rain! 🌸',
    commentQuestion: 'Madad karne ke liye paisa chahiye ya bada dil — 1 ya 2? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#MaaLakshmi', '#AdiShankaracharya', '#HinduMythology', '#VedicWisdom'],
    visuals: ['young monk adi shankara chanting sacred stotram', 'humble village hut yard golden light rays', 'golden amla fruits raining from celestial clouds', 'goddess lakshmi smiling golden lotus shower'],
  },
];

/**
 * Dynamically synthesizes a tight 25-35s high-retention Vedic Katha / Sanatan script.
 */
export async function generateSlot2Content(customTopic = null) {
  const occasion = getTodayOccasion();
  const recentTopics = getRecentTopicsForSlot('slot2', 12);
  logger.info(`[Slot 2 Devotional] Anti-Repeat Memory: ${recentTopics.length} recent stories on cooldown.`);

  const topicSeed = customTopic || (occasion?.slot2?.title ? occasion.slot2.title : null);

  // 1. Attempt dynamic AI generation with Gemini
  let aiData = null;
  const systemPrompt = `You are a master short-form storyteller of Sanatan Dharma, Vedic Katha, and Puranic mysteries.
Write a TIGHT, high-retention 25-35 second short-form script (STRICTLY 55-68 Hindi words total across hook + story + ending) in pure Devanagari Hindi for Edge TTS, paired with punchy English subtitles.

STRICT HIGH-RETENTION STRUCTURE (ZERO SLOW INTRO OR FILLER):
1. 0–2s Scroll-Stopper Hook (9-12 Hindi words): Open IMMEDIATELY with a mystery, twist, or shock question. Never start with "नमस्कार" or slow introductions.
2. Core Story Beats (30-37 Hindi words): Rapid setup, dramatic turning point, and divine climax.
3. Comment-Trigger Ending (final 3s, 14-18 Hindi words): Brief insight + direct 2-option viewer question or devotional comment prompt to trigger comments and rewatch loops!

CRITICAL VOICEOVER RULE:
- Write ALL Hindi fields ("hookHindi", "storyHindi", "takeawayHindi") 100% in pure Devanagari script (no English letters inside speech fields).

CAPTION & OVERLAY METADATA:
- "headline": Bold 3-5 English word scroll-stopper banner for top screen (ALL CAPS style, no emojis).
- "captionHook": 1 crisp curious English/Hinglish sentence with natural keywords (e.g. Krishna, Shiva, Sanatan, Mahabharata).
- "commentQuestion": 1 short engaging Hinglish question ending with 👇.
- "hashtags": Array of 4-5 focused hashtags (e.g. ["#SanatanDharma", "#LordShiva", "#HinduMythology", "#BhaktiStories", "#ShivKatha"]).
- "visualSceneQueries": Array of 6-8 distinct visual scene queries strictly locked to this exact deity/story.`;

  const prompt = `Generate a high-retention 25-35s Vedic Katha / Sanatan Dharma Reel script.
Topic Preference: ${topicSeed || 'Captivating untold or dramatic episode from Puranas, Shiva Purana, Bhagavatam, or Ramayana'}
Anti-Repeat Constraint (DO NOT repeat any of these recent topics):
${recentTopics.map((t) => `- ${t}`).join('\n')}

Return JSON with this exact schema:
{
  "title": "Curiosity Title with Emoji (max 60 chars)",
  "headline": "3-5 WORD BOLD HOOK BANNER",
  "deity": "Main Deity or Divine Figure",
  "hookHindi": "Devanagari 0-2s scroll-stopper hook (9-12 words)",
  "hookEnglish": "Punchy English translation of hook",
  "storyHindi": "Devanagari fast turning point & climax (30-37 words)",
  "storyEnglish": "Punchy English translation of story",
  "takeawayHindi": "Devanagari final 3s insight + direct 2-option viewer question (14-18 words)",
  "takeawayEnglish": "Punchy English translation of comment-trigger ending",
  "captionHook": "1-line curious Reel caption hook with natural keywords",
  "commentQuestion": "Engaging Hinglish comment question ending with 👇",
  "hashtags": ["#SanatanDharma", "#HinduMythology", "#BhaktiStories", "#VedicWisdom", "#SanatanStories"],
  "visualSceneQueries": [
    "scene 1 query matching hook",
    "scene 2 query matching setting",
    "scene 3 query matching character tension",
    "scene 4 query matching turning point",
    "scene 5 query matching divine climax",
    "scene 6 query matching sacred resolution"
  ],
  "tags": ["sanatandharma", "devotional", "bhakti", "hindumythology"]
}`;

  aiData = await generateGeminiJson({
    prompt,
    systemPrompt,
    temperature: 0.65,
    maxOutputTokens: 900,
  });

  // 2. Dynamic Procedural Synthesizer (Fallback when Gemini is offline)
  let chosenData;
  if (aiData && aiData.title && aiData.hookHindi && aiData.storyHindi && aiData.takeawayHindi) {
    chosenData = aiData;
  } else {
    logger.info('[Slot 2 Devotional] Using dynamic high-retention Vedic katha synthesizer.');
    let availableSeeds = VEDIC_EPISODE_SEEDS.filter(
      (s) => !isStoryOnCooldown('slot2', s.id, 21) && !isTopicRecentlyPublished(s.deity, 30)
    );
    if (topicSeed) {
      const matched = VEDIC_EPISODE_SEEDS.filter(
        (s) =>
          s.id.toLowerCase().includes(topicSeed.toLowerCase()) ||
          s.deity.toLowerCase().includes(topicSeed.toLowerCase())
      );
      if (matched.length > 0) availableSeeds = matched;
    }
    const seed =
      availableSeeds.length > 0
        ? availableSeeds[Math.floor(Math.random() * availableSeeds.length)]
        : VEDIC_EPISODE_SEEDS[Math.floor(Math.random() * VEDIC_EPISODE_SEEDS.length)];

    chosenData = {
      title: `${seed.deity}: Untold Sanatan Mystery 🕉️`,
      headline: seed.headline,
      deity: seed.deity,
      hookHindi: seed.hook,
      hookEnglish: seed.hookEnglish,
      storyHindi: seed.storyHindi,
      storyEnglish: seed.storyEnglish,
      takeawayHindi: seed.lesson,
      takeawayEnglish: seed.lessonEnglish,
      captionHook: seed.captionHook,
      commentQuestion: seed.commentQuestion,
      hashtags: seed.hashtags,
      visualSceneQueries: seed.visuals,
      tags: ['sanatandharma', 'devotional', 'bhakti', 'hindumythology'],
      seedId: seed.id,
    };
  }

  // Record story usage
  recordUsedStory('slot2', chosenData.seedId || chosenData.title, chosenData.title);

  // Format 3-part high-retention Vedic Katha progression
  const formattedSegments = [
    {
      hindi: chosenData.hookHindi.trim(),
      english: chosenData.hookEnglish.trim(),
    },
    {
      hindi: chosenData.storyHindi.trim(),
      english: chosenData.storyEnglish.trim(),
    },
    {
      hindi: chosenData.takeawayHindi.trim(),
      english: chosenData.takeawayEnglish.trim(),
    },
  ];

  const voiceScript = formattedSegments.map((s) => s.hindi).join(' ');
  const subtitleText = formattedSegments.map((s) => s.english).join(' ');

  // Single-source visual background: 6-8 scenes strictly locked to deity/story
  const visualSceneQueries =
    Array.isArray(chosenData.visualSceneQueries) && chosenData.visualSceneQueries.length >= 4
      ? chosenData.visualSceneQueries
      : [
          `${chosenData.deity} divine temple glowing lamps`,
          `${chosenData.deity} holy darshan golden aura`,
          `${chosenData.deity} sacred puja river aarti`,
          `${chosenData.deity} peaceful spiritual blessings`,
        ];

  const primaryVisualQuery = visualSceneQueries[0];
  const secondaryVisualQuery = visualSceneQueries[1] || `${chosenData.deity} spiritual aura`;
  const altQueries = visualSceneQueries.slice(2);

  // Background devotional music
  const bgMusicPath = path.join(config.assetsDir, 'audio', 'devotional.mp3');

  const captionHook = chosenData.captionHook || chosenData.hookEnglish || chosenData.title;
  const commentQuestion =
    chosenData.commentQuestion || 'Aap is par kya sochte ho? Comment mein likho 👇';
  const hashtags = getFocusedSlotHashtags(
    'slot2',
    chosenData.hashtags || chosenData.tags || [],
    `${chosenData.title} ${chosenData.deity} ${captionHook}`
  );

  const description = formatHighDiscoveryCaption({
    title: chosenData.title,
    slot: 'slot2',
    tags: chosenData.tags || [],
    captionHook,
    commentQuestion,
    hashtags,
  });

  const rawHeadline = (chosenData.headline || chosenData.title)
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .trim();
  const headline = rawHeadline.length <= 42
    ? rawHeadline
    : rawHeadline.slice(0, 42).replace(/\s+\S*$/, '').trim();

  return {
    slot: 'slot2',
    slotName: 'Devotional (Sanatan Dharma Katha)',
    title: chosenData.title.slice(0, 95),
    headline,
    deity: chosenData.deity,
    epicBadge: 'SANATAN DHARMA • KATHA',
    description,
    captionHook,
    commentQuestion,
    hashtags,
    voiceScript,
    subtitleText,
    englishSubtitles: subtitleText,
    segments: formattedSegments,
    visualQuery: primaryVisualQuery,
    secondaryQuery: secondaryVisualQuery,
    altQueries,
    visualSceneQueries,
    clipPath: null,
    bgMusicPath,
    voice: config.voices.slot2,
    pitch: '-1Hz',
    rate: '+6%',
    tags: [
      'sanatandharma',
      'devotional',
      'bhakti',
      'hindumythology',
      ...(chosenData.tags || []),
    ],
    categoryId: '22',
  };
}
