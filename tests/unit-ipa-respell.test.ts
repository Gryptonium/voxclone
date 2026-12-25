import { describe, expect, it } from 'vitest';
import { ipaToRespelling, isEnglishLanguage, wiktionaryLanguageCode } from '@/lib/ipa-respell';

describe('ipaToRespelling', () => {
  it('converts English IPA phonemes to a pronounceable approximation', () => {
    expect(ipaToRespelling('/məˈʃiːn/')).toBe('muhsheen'); // machine
    expect(ipaToRespelling('θɔːt')).toBe('thawt'); // thought
    expect(ipaToRespelling('dʒʌdʒ')).toBe('juhj'); // judge
    expect(ipaToRespelling('sɪŋ')).toBe('sihng'); // sing
    expect(ipaToRespelling('pleɪ')).toBe('play'); // play
    expect(ipaToRespelling('aʊt')).toBe('owt'); // out
    expect(ipaToRespelling('bɔɪ')).toBe('boy'); // boy
    expect(ipaToRespelling('hɜːr')).toBe('hur'); // her (r-colored)
  });

  it('strips stress marks, syllable dots, length marks, and slashes', () => {
    expect(ipaToRespelling('/ˈkæf.i.klɑːtʃ/')).toBe('kafeeklahch'); // kaffeeklatsch
    expect(ipaToRespelling('ˌɪn.tərˈnæʃ.ə.nəl')).toBe('ihntuhrnashuhnuhl'); // international
  });

  it('treats consonant digraphs as single phonemes', () => {
    expect(ipaToRespelling('tʃeɪndʒ')).toBe('chaynj'); // change
    expect(ipaToRespelling('ʃɪp')).toBe('shihp'); // ship
    expect(ipaToRespelling('ðɪs')).toBe('thihs'); // this
    expect(ipaToRespelling('juːz')).toBe('yooz'); // use
  });

  it('returns null for empty input, unrecognized phonemes, and null — never garbage', () => {
    expect(ipaToRespelling('')).toBeNull();
    expect(ipaToRespelling(null)).toBeNull();
    expect(ipaToRespelling(undefined)).toBeNull();
    // ø and ʁ are not English phonemes — refuse rather than mispronounce.
    expect(ipaToRespelling('/bø/')).toBeNull();
    expect(ipaToRespelling('bʁɔt')).toBeNull();
  });
});

describe('isEnglishLanguage', () => {
  it('recognizes English variants and rejects others', () => {
    expect(isEnglishLanguage('en-US')).toBe(true);
    expect(isEnglishLanguage('en-GB')).toBe(true);
    expect(isEnglishLanguage('en')).toBe(true);
    expect(isEnglishLanguage('fr-FR')).toBe(false);
    expect(isEnglishLanguage('de-DE')).toBe(false);
  });
});

describe('ipaToRespelling — cross-language IPA', () => {
  it('converts French IPA when phonemes fall in the English respelling table', () => {
    // /sɛl/ (sel = salt) — ɛ, s, l are all in the English table
    expect(ipaToRespelling('/sɛl/')).toBe('sehl');
    // /fɛt/ (fête = festival)
    expect(ipaToRespelling('/fɛt/')).toBe('feht');
  });

  it('converts German IPA when phonemes fall in the English respelling table', () => {
    // /ʃtʁaːsə/ — ʁ is not in the table → null
    expect(ipaToRespelling('/ʃtʁaːsə/')).toBeNull();
    // /bʊk/ (Buch without ʁ) — all in the table
    expect(ipaToRespelling('/bʊk/')).toBe('buhk');
    // /ʃtʊl/ (Stuhl) — ʃ, t, ʊ, l are all in the table
    expect(ipaToRespelling('/ʃtʊl/')).toBe('shtuhl');
    // /fɪʃ/ (Fisch = fish)
    expect(ipaToRespelling('/fɪʃ/')).toBe('fihsh');
  });

  it('converts Spanish IPA when phonemes fall in the English respelling table', () => {
    // /sɛs/ (ses) — all symbols in the English table
    expect(ipaToRespelling('/sɛs/')).toBe('sehs');
    // /fʊl/ — consonants and vowels in the table
    expect(ipaToRespelling('/fʊl/')).toBe('fuhl');
  });

  it('returns null for IPA with symbols outside the table regardless of language', () => {
    // French ɲ (gn sound) — not in English table
    expect(ipaToRespelling('/aɲ/')).toBeNull();
    // German ç (ich-laut) — not in English table
    expect(ipaToRespelling('/ɪç/')).toBeNull();
    // Spanish ɲ
    expect(ipaToRespelling('/iˈɲa.njo/')).toBeNull();
  });
});

describe('wiktionaryLanguageCode', () => {
  it('returns the two-letter code for supported languages', () => {
    expect(wiktionaryLanguageCode('en-US')).toBe('en');
    expect(wiktionaryLanguageCode('en')).toBe('en');
    expect(wiktionaryLanguageCode('fr-FR')).toBe('fr');
    expect(wiktionaryLanguageCode('fr')).toBe('fr');
    expect(wiktionaryLanguageCode('de-DE')).toBe('de');
    expect(wiktionaryLanguageCode('de')).toBe('de');
    expect(wiktionaryLanguageCode('es-ES')).toBe('es');
    expect(wiktionaryLanguageCode('es')).toBe('es');
  });

  it('returns null for unsupported languages', () => {
    expect(wiktionaryLanguageCode('it-IT')).toBeNull();
    expect(wiktionaryLanguageCode('ja-JP')).toBeNull();
    expect(wiktionaryLanguageCode('pt-BR')).toBeNull();
    expect(wiktionaryLanguageCode('zh-CN')).toBeNull();
  });
});
