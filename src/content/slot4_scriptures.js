import path from 'path';
import fs from 'fs';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import { getTodayOccasion } from './festival_calendar.js';
import { fetchScriptureClip } from '../utils/media_fetcher.js';
import {
  isStoryOnCooldown,
  recordUsedStory,
  getRecentTopicsForSlot,
  isTopicRecentlyPublished,
} from '../utils/publish_history.js';
import { generateGeminiJson } from '../utils/gemini_client.js';
import { formatHighDiscoveryCaption, getFocusedSlotHashtags } from '../utils/text_utils.js';

/**
 * Procedural knowledge bank of untold epic episodes & moral dilemmas from Itihasa
 * (Mahabharata, Ramayana, Bhagavad Gita) tuned for tight 25-35s high-retention Reels.
 */
const EPIC_SCRIPTURE_SEEDS = [
  {
    id: 'yaksha_prashna_yudhishthira',
    epic: 'Mahabharata (Vana Parva)',
    theme: 'Yaksha Prashna: The Greatest Wonder',
    headline: '4 PANDAVAS FELL! ONE RIDDLE SAVED THEM',
    hook: 'जब चारों पांडव रहस्यमयी सरोवर पर गिर पड़े, तो यक्ष ने युधिष्ठिर से क्या पूछा?',
    hookEnglish: 'When four Pandavas collapsed beside the enchanted lake, what did the Yaksha ask Yudhishthira?',
    storyHindi: 'यक्ष ने पूछा—संसार का सबसे बड़ा आश्चर्य क्या है? युधिष्ठिर ने कहा—हर दिन इंसान मृत्यु देखता है, फिर भी ऐसे जीता है जैसे वह कभी मरेगा ही नहीं!',
    storyEnglish: 'What is the world greatest wonder? Yudhishthira answered—humans witness death every single day, yet live as though they are immortal!',
    lesson: 'अगर आप वहां होते—सबसे पहले किस भाई को जीवित चुनते, भीम या अर्जुन? कमेंट करें!',
    lessonEnglish: 'If you were Yudhishthira—would you revive Bhima or Arjuna first? Comment below!',
    captionHook: 'The haunting Mahabharata riddle by the Yaksha that revived the Pandavas! 🕉️',
    commentQuestion: 'Aap Yudhishthira ki jagah hote toh pehle kise jivit chunte — 1 (Bhima) ya 2 (Arjuna)? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#Mahabharata', '#HinduMythology', '#BhagavadGita', '#SanatanStories'],
    visuals: ['mysterious crystal forest lake mahabharata', 'yudhishthira noble king folded hands questions', 'glowing celestial spirit yaksha water reflection', 'four fallen brothers revived divine golden sunlight'],
  },
  {
    id: 'karna_unshakable_friendship',
    epic: 'Mahabharata (Udyoga Parva)',
    theme: 'Karna Shocking Reply to Krishna',
    headline: 'KARNA REJECTED HIS OWN CROWN!',
    hook: 'जब श्री कृष्ण ने बताया कि कर्ण खुद सबसे बड़े पांडव हैं, तो कर्ण ने क्या जवाब दिया?',
    hookEnglish: 'When Lord Krishna revealed Karna was the eldest Pandava, what shocked even Krishna?',
    storyHindi: 'कृष्ण ने कर्ण को राजसिंहासन और पांडवों का साथ देने का प्रस्ताव दिया। पर कर्ण ने कहा—जिस दुर्योधन ने अपमान में मेरा हाथ थामा, युद्ध में मैं उसे धोखा नहीं दूंगा!',
    storyEnglish: 'Krishna offered Karna the throne and Pandava brotherhood—yet Karna refused to betray Duryodhana, the sole friend who stood by him during humiliation.',
    lesson: 'अगर आप कर्ण की जगह होते—तो क्या मित्रता चुनते या परिवार? कमेंट में 1 या 2 लिखें!',
    lessonEnglish: 'In Karna place—would you choose loyalty to your friend or your family? Comment 1 or 2!',
    captionHook: 'Why did Karna refuse Lord Krishna offer to become the Pandava King in Mahabharata? ⚔️',
    commentQuestion: 'Aap Karna ki jagah hote toh kya chunte — 1 (Dosti) ya 2 (Parivar)? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#Mahabharata', '#Karna', '#BhagavadGita', '#HinduMythology'],
    visuals: ['lord krishna talking to karna chariot sunset', 'karna warrior golden armor sorrowful noble eyes', 'chariot wheel moving dusty kurukshetra ground', 'sacred gita chariot krishna guiding mahabharata'],
  },
  {
    id: 'king_shibi_and_the_hawk',
    epic: 'Mahabharata (Aranyaka Parva)',
    theme: 'King Shibi Ultimate Sacrifice',
    headline: 'KING WEIGHED HIMSELF FOR A DOVE!',
    hook: 'एक छोटे से कबूतर की जान बचाने के लिए राजा शिबि खुद तराजू पर क्यों बैठ गए?',
    hookEnglish: 'Why did mighty King Shibi step onto the weighing scale himself to save one tiny dove?',
    storyHindi: 'शिकारी बाज ने कबूतर छोड़ने के बदले राजा से उसी के बराबर मांस मांगा। राजा शिबि ने अपना मांस काटकर रखा, पर पलड़ा न झुका—तब राजा खुद तराजू पर बैठ गए!',
    storyEnglish: 'A hawk demanded King Shibi flesh equal to the dove weight. Even as he carved his own limb, the scale stayed light—so the King stepped on himself!',
    lesson: 'क्या धर्म निभाने के लिए सर्वस्व त्याग सही है या अपनी सीमा तय करना? कमेंट करें!',
    lessonEnglish: 'Does Dharma demand total sacrifice or practical limits? Comment your view!',
    captionHook: 'The untold Mahabharata test of King Shibi that stunned even the celestial gods! 🕉️',
    commentQuestion: 'Kya sharan mein aaye ki raksha sabse bada Dharma hai? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#Mahabharata', '#HinduMythology', '#VedicWisdom', '#SanatanStories'],
    visuals: ['king shibi royal court ancient weighing scale', 'white dove trembling resting on king palm', 'golden hawk fire eyes testing righteous ruler', 'divine indra agni appearing blessing holy king'],
  },
  {
    id: 'arjuna_bird_eye_test',
    epic: 'Mahabharata (Adi Parva)',
    theme: 'Dronacharya Eye of the Bird Focus',
    headline: 'WHY DRONA CHOSE ONLY ARJUNA!',
    hook: 'गुरु द्रोणाचार्य ने सभी राजकुमारों को रोककर केवल अर्जुन को ही तीर चलाने को क्यों कहा?',
    hookEnglish: 'Why did Guru Dronacharya forbid every royal prince and allow only Arjuna to shoot?',
    storyHindi: 'किसी को पेड़ दिखा, किसी को पत्ते और आसमान। पर जब अर्जुन से पूछा गया तो वे बोले—गुरुदेव, मुझे सिर्फ चिड़िया की काली आंख दिखाई दे रही है, और कुछ नहीं!',
    storyEnglish: 'Others saw trees, sky, and branches—but Arjuna answered calmly, Guru, I see nothing except the dark pupil of that bird eye!',
    lesson: 'आपकी सफलता में सबसे बड़ी रुकावट क्या है—आलस्य या ध्यान भटकना? कमेंट में 1 या 2 लिखें!',
    lessonEnglish: 'What blocks success most—laziness or distraction? Comment 1 or 2!',
    captionHook: 'The Mahabharata focus secret that made Arjuna invincible on the battlefield! 🏹',
    commentQuestion: 'Safalta mein sabse badi rukawat kya hai — 1 (Aalasya) ya 2 (Distraction)? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#Mahabharata', '#Arjuna', '#BhagavadGita', '#HinduMythology'],
    visuals: ['guru dronacharya pointing bow arrow gurukula', 'wooden bird tree branch forest archery target', 'young arjuna drawing bowstring intense eyes', 'arrow striking wooden bird eye bullseye golden spark'],
  },
  {
    id: 'vidura_fearless_counsel',
    epic: 'Mahabharata (Sabha Parva)',
    theme: 'Vidura Unbroken Dharma Stand',
    headline: 'THE ONE MAN WHO DEFIED THE COURT!',
    hook: 'जब हस्तिनापुर की पूरी राजसभा डर से चुप थी, तब केवल विदुर ने क्यों आवाज़ उठाई?',
    hookEnglish: 'When Hastinapura entire royal court froze in fear, why did Vidura alone defy the throne?',
    storyHindi: 'द्यूत सभा में बड़े-बड़े महारथी मौन बैठे रहे, पर महामंत्री विदुर ने खुलेआम कहा—अधर्म का समर्थन करने वाला राज्य अपने विनाश को स्वयं न्योता देता है!',
    storyEnglish: 'While legendary warriors stayed silent in the dice hall, Vidura warned the king aloud—a court that shields injustice invites its own total ruin!',
    lesson: 'अन्याय के सामने चुप रहना सही है या परिणाम की परवाह किए बिना सच बोलना? कमेंट करें!',
    lessonEnglish: 'Stay silent before injustice or speak truth regardless of cost? Comment below!',
    captionHook: 'When Mahatma Vidura stood alone against injustice inside Hastinapura royal court! 🔱',
    commentQuestion: 'Aap sach bolna chunte ho ya shanti ke liye chup rehna — 1 ya 2? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#Mahabharata', '#ViduraNeeti', '#HinduMythology', '#SanatanStories'],
    visuals: ['hastinapura royal court grand pillars throne', 'mahatma vidura wise counselor fearless standing speech', 'elder kings looking down guilty shadows court', 'divine dharma wheel glowing cosmic truth'],
  },
  {
    id: 'bharata_paduka_ruling',
    epic: 'Valmiki Ramayana (Ayodhya Kanda)',
    theme: 'Bharata Governance Through Rama Padukas',
    headline: '14 YEARS RULE WITHOUT THE THRONE!',
    hook: 'चौदह साल तक अयोध्या के राजा होते हुए भी भरत सिंहासन पर कभी क्यों नहीं बैठे?',
    hookEnglish: 'Why did Prince Bharata govern Ayodhya for 14 years without ever touching the golden throne?',
    storyHindi: 'माता के कारण मिले राज्य को ठुकराकर भरत ने प्रभु राम की चरण पादुकाएं सिंहासन पर रखीं, और खुद एक संन्यासी बनकर कुटिया से अयोध्या की रक्षा की!',
    storyEnglish: 'Rejecting the crown won for him, Bharata placed Shri Rama wooden sandals on the throne and lived as an ascetic outside the palace for 14 years.',
    lesson: 'आज के समय में ऐसा त्याग संभव है या नहीं? कमेंट में हां या जय श्री राम लिखें!',
    lessonEnglish: 'Is such selfless leadership possible today? Comment YES or Jai Shri Ram!',
    captionHook: 'How Bharata ruled Ayodhya for 14 years using only Lord Rama sacred wooden sandals! 🏹',
    commentQuestion: 'Kya aaj ke samay mein Bharata jaisa tyag mumkin hai? Comment mein Jai Shri Ram likho 👇',
    hashtags: ['#SanatanDharma', '#Ramayana', '#JaiShriRam', '#HinduMythology', '#SanatanStories'],
    visuals: ['wooden paduka sandals placed on royal golden throne', 'bharata prince wearing hermit ascetic clothes', 'ayodhya citizens folded hands reverent darshan', 'sacred royal flags fluttering over ancient city'],
  },
  {
    id: 'krishna_broken_chariot_vow',
    epic: 'Mahabharata (Bhishma Parva)',
    theme: 'When Krishna Almost Broke His Own Vow',
    headline: 'WHY KRISHNA LIFTED A CHARIOT WHEEL!',
    hook: 'हथियार न उठाने की कसम के बाद भी श्री कृष्ण रथ का पहिया लेकर क्यों दौड़े?',
    hookEnglish: 'Despite vowing never to lift a weapon, why did Krishna charge with a broken chariot wheel?',
    storyHindi: 'भीष्म पितामह के बाणों से जब अर्जुन संकट में घिरे और युद्ध धर्म खतरे में पड़ा, तो भक्त के मान के लिए स्वयं भगवान ने अपनी प्रतिज्ञा तोड़ने का संकल्प दिखा दिया!',
    storyEnglish: 'When Bhishma fierce arrows overwhelmed Arjuna and threatened Dharma, Lord Krishna dropped the reins—ready to shatter His own vow just to shield His devotee!',
    lesson: 'भीष्म की प्रतिज्ञा बड़ी थी या कृष्ण का भक्त प्रेम? कमेंट में 1 या 2 लिखें!',
    lessonEnglish: 'What mattered more—Bhishma vow or Krishna love for His devotee? Comment 1 or 2!',
    captionHook: 'The dramatic Kurukshetra moment when Lord Krishna broke His non-combat vow for Arjuna! 🕉️',
    commentQuestion: 'Bhishma ki pratigya badi thi ya Krishna ka bhakt prem — 1 ya 2? Comment mein likho 👇',
    hashtags: ['#SanatanDharma', '#Mahabharata', '#BhagavadGita', '#LordKrishna', '#HinduMythology'],
    visuals: ['kurukshetra chariot battle sunset krishna arjuna', 'broken wooden chariot wheel glowing cosmic aura', 'bhishma pitamah bow arrows battlefield', 'lord krishna fierce divine form battlefield'],
  },
];

/**
 * Dynamically generates a tight 25-35s high-retention epic scripture Reel for Slot 4.
 */
export async function generateSlot4Content(customTopic = null) {
  const occasion = getTodayOccasion();
  const recentTopics = getRecentTopicsForSlot('slot4', 12);
  logger.info(`[Slot 4 Scriptures] Anti-Repeat Memory: ${recentTopics.length} recent topics on cooldown.`);

  const topicSeed = customTopic || (occasion?.slot4?.title ? occasion.slot4.title : null);

  // 1. Attempt dynamic AI generation with Gemini
  let aiData = null;
  const systemPrompt = `You are a master short-form storyteller specializing in untold episodes from Mahabharata, Ramayana, and Bhagavad Gita.
Write a TIGHT, high-retention 25-35 second narration (STRICTLY 55-68 Hindi words total across hook + story + ending) in pure Devanagari Hindi for Edge TTS, paired with punchy English subtitles.

STRICT HIGH-RETENTION STRUCTURE (ZERO SLOW INTRO OR FILLER):
1. 0–2s Scroll-Stopper Hook (9-12 Hindi words): Start IMMEDIATELY with a high-stakes dilemma, secret question, or dramatic twist.
2. Core Epic Story (30-37 Hindi words): Clear confrontation, turning point, and righteous climax.
3. Comment-Trigger Ending (final 3s, 14-18 Hindi words): Crisp Dharma insight + direct 2-option Mahabharata/Ramayana viewer question to drive comments and rewatch loops!

CRITICAL ANTI-REPEAT RULE:
Do NOT generate or reuse any of these recently covered stories:
${recentTopics.map((t) => `- ${t}`).join('\n')}

PRONUNCIATION & CAPTION RULE:
- Hindi voiceover MUST be 100% Devanagari script (no English letters inside speech fields).
- Include bold "headline" (3-5 English words), "captionHook" (1 crisp line with keywords), "commentQuestion" (Hinglish with 👇), "hashtags" (4-5 focused tags), and 6-8 "visualSceneQueries" strictly locked to this story.`;

  const userPrompt = topicSeed
    ? `Create a high-retention 25-35s epic scripture Reel focusing on: "${topicSeed}".`
    : `Select a gripping, untold or dramatic episode from the Mahabharata, Ramayana, or Bhagavad Gita NOT in the forbidden list above.`;

  const prompt = `${userPrompt}

Return ONLY a valid JSON object matching this schema:
{
  "title": "Curiosity Title with Emoji (max 65 chars)",
  "headline": "3-5 WORD BOLD HOOK BANNER",
  "epic": "Mahabharata / Ramayana / Bhagavad Gita",
  "hookHindi": "Dramatic 0-2s opening hook in Devanagari (9-12 words)",
  "hookEnglish": "Punchy English translation of hook",
  "storyHindi": "Epic turning point & climax in Devanagari (30-37 words)",
  "storyEnglish": "Punchy English translation of story beats",
  "takeawayHindi": "Dharma insight + direct 2-option viewer question in Devanagari (14-18 words)",
  "takeawayEnglish": "Punchy English translation of comment-trigger ending",
  "captionHook": "1-line curious caption hook with natural Mahabharata/Ramayana/Gita keywords",
  "commentQuestion": "Engaging Hinglish comment question ending with 👇",
  "hashtags": ["#SanatanDharma", "#Mahabharata", "#Ramayana", "#HinduMythology", "#BhagavadGita"],
  "visualSceneQueries": [
    "scene 1 specific visual query matching hook",
    "scene 2 specific visual query matching setting",
    "scene 3 specific visual query matching epic dilemma",
    "scene 4 specific visual query matching turning point",
    "scene 5 specific visual query matching climax",
    "scene 6 specific visual query matching resolution"
  ],
  "tags": ["mahabharata", "ramayana", "bhagavadgita", "sanatandharma", "hindumythology"]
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
    logger.info('[Slot 4 Scriptures] Using dynamic high-retention epic scripture synthesizer.');
    let availableSeeds = EPIC_SCRIPTURE_SEEDS.filter(
      (s) => !isStoryOnCooldown('slot4', s.id, 21) && !isTopicRecentlyPublished(s.theme, 30)
    );
    if (topicSeed) {
      const matched = EPIC_SCRIPTURE_SEEDS.filter(
        (s) =>
          s.id.toLowerCase().includes(topicSeed.toLowerCase()) ||
          s.epic.toLowerCase().includes(topicSeed.toLowerCase()) ||
          s.theme.toLowerCase().includes(topicSeed.toLowerCase())
      );
      if (matched.length > 0) availableSeeds = matched;
    }
    const seed =
      availableSeeds.length > 0
        ? availableSeeds[Math.floor(Math.random() * availableSeeds.length)]
        : EPIC_SCRIPTURE_SEEDS[Math.floor(Math.random() * EPIC_SCRIPTURE_SEEDS.length)];

    chosenData = {
      title: `${seed.theme} 🕉️ | ${seed.epic.split(' ')[0]}`,
      headline: seed.headline,
      epic: seed.epic,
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
      tags: ['mahabharata', 'ramayana', 'bhagavadgita', 'sanatandharma', 'hindumythology'],
      seedId: seed.id,
    };
  }

  // Record scripture usage
  recordUsedStory('slot4', chosenData.seedId || chosenData.title, chosenData.title);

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

  const bgMusicPath = path.join(config.assetsDir, 'audio', 'scriptures.mp3');

  const captionHook = chosenData.captionHook || chosenData.hookEnglish || chosenData.title;
  const commentQuestion =
    chosenData.commentQuestion || 'Aap is par kya sochte ho? Comment mein likho 👇';
  const hashtags = getFocusedSlotHashtags(
    'slot4',
    chosenData.hashtags || chosenData.tags || [],
    `${chosenData.title} ${chosenData.epic} ${captionHook}`
  );

  const description = formatHighDiscoveryCaption({
    title: chosenData.title,
    slot: 'slot4',
    tags: chosenData.tags || [],
    captionHook,
    commentQuestion,
    hashtags,
  });

  const rawHeadline = (chosenData.headline || chosenData.title)
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\|.*$/, '')
    .trim();
  const headline = rawHeadline.length <= 42
    ? rawHeadline
    : rawHeadline.slice(0, 42).replace(/\s+\S*$/, '').trim();

  return {
    slot: 'slot4',
    slotName: 'Epic Hindu Scriptures & Untold Stories (Mahabharata & Ramayana)',
    title: chosenData.title.slice(0, 95),
    headline,
    epic: chosenData.epic,
    deity: chosenData.epic || chosenData.theme,
    description,
    captionHook,
    commentQuestion,
    hashtags,
    tags: chosenData.tags || [
      'mahabharata', 'ramayana', 'bhagavadgita', 'sanatandharma', 'hindumythology',
    ],
    voice: config.voices.slot4 || config.voices.slot2 || 'hi-IN-MadhurNeural',
    pitch: '-1Hz',
    rate: '+6%',
    voiceScript,
    subtitleText,
    englishSubtitles: subtitleText,
    segments: formattedSegments,
    introDuration: 0,
    isDualAudio: false,
    bgMusicPath,
    epicBadge: (chosenData.epic || 'EPIC SCRIPTURES • UNTOLD').toUpperCase().slice(0, 28),
    visualSceneQueries: chosenData.visualSceneQueries || [
      'ancient sacred hindu temple gold',
      'sacred scripture holy fire prayer',
      'divine statue darshan sanctum',
      'spiritual himalayas meditation atmosphere',
    ],
    categoryId: '22',
  };
}
