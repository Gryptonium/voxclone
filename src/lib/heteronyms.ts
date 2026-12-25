/**
 * Context-aware heteronym resolution (client-safe, no server-only imports).
 *
 * Words like "read", "live", and "lead" have pronunciations that depend on
 * grammar, and TTS engines guess from context — often wrong. This resolver
 * picks the right variant from surrounding words and returns a dictionary
 * entry: the IPA form (for cache/record-keeping) plus the TTS-friendly
 * spelling that text-only engines (no IPA/SSML channel) can actually
 * pronounce. When context is ambiguous, it returns null and the original word
 * is left untouched — the model's own reading is the fallback.
 *
 * All rules are conservative: a hint must be present, otherwise no guess.
 */

export interface HeteronymEntry {
  /** The word (lowercase) this entry resolves. */
  word: string;
  /** IPA for the chosen sense, e.g. /rɛd/. */
  ipa: string;
  /** Pronunciation-friendly spelling to send to a text-only TTS engine. */
  ttsText: string;
  /** Human label for the chosen sense (used in cache source notes). */
  sense: string;
}

interface HeteronymRule {
  word: string;
  senses: Array<{
    sense: string;
    ipa: string;
    ttsText: string;
    /** Regexes against the sentence; the FIRST matching sense wins. */
    hints: RegExp[];
  }>;
}

// Hint order matters: for each word, the sense whose hints are listed first
// wins when several match. Ambiguous cases (no hint matched) resolve to null.
const RULES: HeteronymRule[] = [
  {
    word: 'read',
    senses: [
      // Past tense: /rɛd/ — "has read", "read yesterday", "I read it".
      {
        sense: 'past',
        ipa: '/rɛd/',
        ttsText: 'red',
        hints: [
          /\b(has|have|had|having)\s+read\b/,
          /\bread\s+(yesterday|last\s+\w+|earlier|before|already|once|twice|thrice)\b/,
          /\bread\s+(it|them|the\s+\w+|this\s+\w+|that\s+\w+)\s+(yesterday|last\s+\w+|earlier|before|already|once|twice|thrice)\b/,
          /\b(just|already|never|ever|once|twice)\s+read\b/,
          // Bare "I read it" is almost always past ("I read it" = past;
          // "I read it every day" is the ambiguous exception the model reads
          // fine from context).
          /\b(I|she|he|they|we|you)\s+read\s+(it|them|aloud|out\s+loud)\b/,
        ],
      },
      // Present/future: /riːd/ — "will read", "read now", "read to me".
      {
        sense: 'present',
        ipa: '/riːd/',
        ttsText: 'reed',
        hints: [
          /\b(will|would|can|could|shall|should|may|might|must|to|let's)\s+read\b/,
          /\bread\s+(now|today|tomorrow|tonight|every\s+\w+|daily|weekly|monthly|aloud\s+to|to\s+(me|us|him|her|them|you|the\s+\w+))\b/,
          /\bread\s+(books?|magazines?|newspapers?|articles?|stories?|novels?|poems?|texts?|scripts?|poetry)\b/,
        ],
      },
    ],
  },
  {
    word: 'live',
    senses: [
      // Verb "to live": /lɪv/ — "live in", "live here".
      {
        sense: 'verb',
        ipa: '/lɪv/',
        ttsText: 'liv',
        hints: [
          /\blive\s+(in|at|with|near|alone|here|there|together|happily|peacefully|abroad|overseas|off)\b/,
          /\b(live|live[sd])\s+in\b/,
        ],
      },
      // Adjective/adverb "live": /laɪv/ — "live show", "live coverage".
      {
        sense: 'adjective',
        ipa: '/laɪv/',
        ttsText: 'lahyv',
        hints: [
          /\blive\s+(show|shows|performance|performances|concert|broadcast|coverage|stream|streaming|recording|recordings|music|band|audience|crowd|event|tv|television|radio|on\s+air|from|tomorrow|tonight|today)\b/,
          /\b(goes?|going?)\s+live\b/,
          /\blive\s+wire\b/,
        ],
      },
    ],
  },
  {
    word: 'lead',
    senses: [
      // Verb "to lead": /liːd/ — "lead the team".
      {
        sense: 'verb',
        ipa: '/liːd/',
        ttsText: 'leed',
        hints: [
          /\blead\s+(the|them|us|me|people|team|group|charge|way|to|by|with|a|an)\b/,
          /\b(leads?|leading)\s+(the|them|us|people|team|group|to|by|with)\b/,
          /\bto\s+lead\b/,
        ],
      },
      // Noun "lead" (metal): /lɛd/ — "lead pipe".
      {
        sense: 'noun-metal',
        ipa: '/lɛd/',
        ttsText: 'led',
        hints: [
          /\blead\s+(pipe|pipes|paint|poisoning|weights?|roof|roofs|ingots?|sheeting|apron|fishing|shot)\b/,
          /\b(heavy|toxic|soft|melted)\s+lead\b/,
        ],
      },
    ],
  },
  {
    word: 'record',
    senses: [
      // Verb "to record": /rɪˈkɔːrd/ — "record the show".
      {
        sense: 'verb',
        ipa: '/rɪˈkɔːrd/',
        ttsText: 'rih-cord',
        hints: [
          /\brecord\s+(the|this|that|every|a|an|your|our|their|my|audio|video|session|episode|song|album|interview|call|conversation|speech)\b/,
          /\b(to|will|would|can|could|should|must)\s+record\b/,
          /\b(recording|records?)\s+(audio|video|sessions?|episodes?|songs?|interviews?|calls?)\b/,
        ],
      },
      // Noun "a record": /ˈrɛkərd/ — "world record".
      {
        sense: 'noun',
        ipa: '/ˈrɛkərd/',
        ttsText: 'reck-urd',
        hints: [
          /\b(a|the|this|that|his|her|their|our|world|new|old|personal|official|guinness)\s+record\b/,
          /\brecord\s+(label|player|company|store|shop|sales|deal|breaking|breaker)\b/,
          /\b(set|broke|holds?|break|beats?)\s+(a\s+)?record\b/,
        ],
      },
    ],
  },
  {
    word: 'wind',
    senses: [
      // Verb "to wind": /waɪnd/ — "wind up", "wind the clock", "wind around".
      {
        sense: 'verb',
        ipa: '/waɪnd/',
        ttsText: 'wynd',
        hints: [
          /\bwind\s+(up|down|around|round|through|over|under|into|onto|itself|it|the|a|an|this|that|clock|clocks|watch|watches|spring|springs|tape|rope|cord|string)\b/,
          /\b(winds|winding)\s+(up|down|around|round|through|the|a|an|clock|watch)\b/,
        ],
      },
      // Noun "wind": /wɪnd/ — "the wind".
      {
        sense: 'noun',
        ipa: '/wɪnd/',
        ttsText: 'wind',
        hints: [
          /\b(the|a|strong|high|heavy|cold|warm|light|gentle|north|south|east|west)\s+wind\b/,
          /\bwind\s+(blows?|blowing|energy|turbine|turbines|farm|farms|power|speed|direction|chill)\b/,
        ],
      },
    ],
  },
  {
    word: 'tear',
    senses: [
      // Verb "to tear": /tɛər/ — "tear up", "tear the paper".
      {
        sense: 'verb',
        ipa: '/tɛər/',
        ttsText: 'tair',
        hints: [
          /\btear\s+(up|down|apart|off|out|through|into|open|it|them|the|a|paper|cloth)\b/,
          /\b(tears?|tore|torn)\s+(up|down|apart|off|out|through|into)\b/,
        ],
      },
      // Noun "a tear": /tɪər/ — "a tear in her eye".
      {
        sense: 'noun-eye',
        ipa: '/tɪər/',
        ttsText: 'teer',
        hints: [
          /\b(a|one|single|first|last|happy|sad|bitter)\s+tear\b/,
          /\btears?\s+(of|in\s+her\s+eyes?|rolled|streamed|fell|welled|filled|in\s+his\s+eyes?)\b/,
          /\b(in\s+)?tears\b/,
        ],
      },
    ],
  },
  {
    word: 'bass',
    senses: [
      // Musical instrument: /beɪs/ — "bass guitar".
      {
        sense: 'instrument',
        ipa: '/beɪs/',
        ttsText: 'bayse',
        hints: [
          /\bbass\s+(guitar|guitars|player|players|fishing|fish|boat|boats|line|lines|lure|lures)\b/,
          /\b(play|plays|playing|played)\s+(the\s+)?bass\b/,
        ],
      },
      // Voice pitch: /bæs/ — "bass voice".
      {
        sense: 'voice',
        ipa: '/bæs/',
        ttsText: 'base',
        hints: [
          /\bbass\s+(voice|voices|singer|singers|clef|notes?|range|line|section|register)\b/,
          /\b(deep|low)\s+bass\b/,
        ],
      },
    ],
  },
  {
    word: 'bow',
    senses: [
      // Bend: /baʊ/ — "take a bow", "bow down".
      {
        sense: 'bend',
        ipa: '/baʊ/',
        ttsText: 'bough',
        hints: [
          /\bbow\s+(down|to|before|low|deeply|slightly|again|once)\b/,
          /\b(take|takes|took|taking|gave|gives|given)\s+(a\s+)?bow\b/,
          /\bbow\s+and\s+arrow\b/,
        ],
      },
      // Ribbon/weapon: /boʊ/ — "bow tie".
      {
        sense: 'ribbon',
        ipa: '/boʊ/',
        ttsText: 'boh',
        hints: [
          /\bbow\s+(tie|ties|arrow|arrows|string|hunting|window|knot|knots|hair)\b/,
          /\b(rainbow|elbow|crossbow|longbow|recurve)\b/,
        ],
      },
    ],
  },
];

const byWord = new Map<string, HeteronymRule>(RULES.map((r) => [r.word, r]));

/**
 * Resolve a heteronym within its sentence. Returns the entry for the matching
 * sense, or null when the word isn't a known heteronym or the context is
 * ambiguous (leave the original text untouched).
 */
export function resolveHeteronym(sentence: string, word: string): HeteronymEntry | null {
  const rule = byWord.get(word.toLowerCase());
  if (!rule) return null;
  const lower = ` ${sentence.toLowerCase().replace(/\s+/g, ' ')} `;
  for (const sense of rule.senses) {
    for (const hint of sense.hints) {
      if (hint.test(lower)) {
        return { word: rule.word, ipa: sense.ipa, ttsText: sense.ttsText, sense: sense.sense };
      }
    }
  }
  return null;
}

/**
 * Apply context-aware heteronym resolution to a sentence: returns a map of
 * word → HeteronymEntry for every occurrence that has an unambiguous context.
 */
export function resolveHeteronymsInText(text: string): Map<string, HeteronymEntry> {
  const resolved = new Map<string, HeteronymEntry>();
  const seen = new Set<string>();
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (seen.has(word)) continue;
    seen.add(word);
    if (!byWord.has(word)) continue;
    const entry = resolveHeteronym(text, word);
    if (entry) resolved.set(word, entry);
  }
  return resolved;
}
