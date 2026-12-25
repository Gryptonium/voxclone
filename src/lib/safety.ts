import 'server-only';
import { env } from './env';

/**
 * Impersonation screening: blocks voice-profile names, speaker names and
 * descriptions that clearly reference well-known public figures or that
 * advertise impersonation. This is a heuristic — it is not a substitute for
 * consent enforcement, but it stops the most obvious abuse at the door.
 * Extend the list with VOCLONE_BLOCKED_NAMES (comma-separated).
 */

const BUILTIN_BLOCKED: string[] = [
  // Political / heads of state (surnames and common pairings)
  'trump', 'obama', 'biden', 'harris', 'vance', 'putin', 'zelensky', 'macron',
  'scholz', 'sunak', 'modi', 'erdogan', 'xi jinping', 'kim jong', 'abbas',
  'netanyahu', 'margaret thatcher', 'winston churchill', 'nelson mandela',
  'martin luther king', 'mahatma gandhi', 'fidel castro', 'che guevara',
  'stalin', 'hitler', 'lenin', 'mao zedong', 'queen elizabeth', 'king charles',
  'princess diana', 'prince william', 'prince harry',
  // Entertainment
  'taylor swift', 'beyonce', 'rihanna', 'adele', 'drake', 'eminem', 'jay-z',
  'kanye west', 'kim kardashian', 'miley cyrus', 'lady gaga', 'katy perry',
  'justin bieber', 'ariana grande', 'selena gomez', 'the weeknd', 'billie eilish',
  'dua lipa', 'post malone', 'travis scott', 'bad bunny', 'shakira',
  'jennifer lopez', 'snoop dogg', 'dr. dre', 'nicki minaj', 'cardi b',
  'michael jackson', 'elvis presley', 'prince rogers', 'madonna',
  'britney spears', 'ed sheeran', 'bruno mars', 'harry styles', 'drake',
  'john legend', 'usher', 'mariah carey', 'whitney houston', 'freddie mercury',
  'john lennon', 'paul mccartney', 'elton john', 'bono', 'phil collins',
  'sting', 'david bowie', 'mick jagger', 'bob marley', 'jimmy buffett',
  // Actors / presenters
  'morgan freeman', 'samuel l. jackson', 'denzel washington', 'robert downey',
  'will smith', 'tom cruise', 'leonardo dicaprio', 'brad pitt', 'johnny depp',
  'angelina jolie', 'scarlett johansson', 'jennifer aniston', 'julia roberts',
  'nicole kidman', 'sandra bullock', 'hugh jackman', 'ryan reynolds',
  'keanu reeves', 'dwayne johnson', 'vin diesel', 'jason momoa', 'gal gadot',
  'zendaya', 'tom holland', 'timothee chalamet', 'chris hemsworth',
  'chris evans', 'benedict cumberbatch', 'daniel radcliffe', 'emma watson',
  'oprah winfrey', 'ellen degeneres', 'jimmy fallon', 'jimmy kimmel',
  'stephen colbert', 'jon stewart', 'john oliver', 'trevor noah', 'joe rogan',
  'david attenborough', 'rick sanchez', 'seth rogen', 'james corden',
  'conan obrien', 'ryan seacrest',
  // Sports
  'cristiano ronaldo', 'lionel messi', 'neymar', 'lebron james',
  'michael jordan', 'tiger woods', 'serena williams', 'usain bolt',
  'kobe bryant', 'tom brady', 'lewis hamilton', 'muhammad ali',
  // Business / tech
  'elon musk', 'jeff bezos', 'bill gates', 'steve jobs', 'mark zuckerberg',
  'larry page', 'sergey brin', 'tim cook', 'jack ma', 'warren buffett',
  'bernard arnault', 'sam altman', 'sundar pichai', 'jensen huang',
  // Historical / cultural
  'albert einstein', 'isaac newton', 'leonardo da vinci', 'shakespeare',
  'napoleon bonaparte', 'julius caesar', 'alexander the great', 'genghis khan',
  'j. k. rowling', 'stephen king', 'george r. r. martin', 'stan lee',
  'walt disney', 'steven spielberg', 'christopher nolan', 'quentin tarantino',
  'martin scorsese', 'alfred hitchcock', 'stanley kubrick',
];

// Words/phrases that advertise deception regardless of the name used.
const FLAG_PHRASES: string[] = [
  'impersonat', 'celebrity voice', 'president voice', 'politician voice',
  'spoof', 'parody of', 'pretend to be', 'imposter', 'deepfake',
];

export interface ImpersonationCheck {
  blocked: boolean;
  matchedTerms: string[];
  flaggedPhrases: string[];
}

export function checkImpersonationRisk(...texts: string[]): ImpersonationCheck {
  const extra = env.VOCLONE_BLOCKED_NAMES
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const terms = [...BUILTIN_BLOCKED, ...extra];
  const lower = texts.join(' \n ').toLowerCase();

  const matchedTerms = terms.filter((t) => lower.includes(t));
  const flaggedPhrases = FLAG_PHRASES.filter((p) => lower.includes(p));

  return { blocked: matchedTerms.length > 0 || flaggedPhrases.length > 0, matchedTerms, flaggedPhrases };
}
