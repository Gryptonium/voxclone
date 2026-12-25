import { describe, expect, it } from 'vitest';
import {
  numberToWords,
  ordinalWords,
  preprocessForSynthesis,
  yearWords,
} from '@/lib/text-preprocess';

describe('numberToWords', () => {
  it('handles small numbers and teens', () => {
    expect(numberToWords(0)).toBe('zero');
    expect(numberToWords(7)).toBe('seven');
    expect(numberToWords(12)).toBe('twelve');
    expect(numberToWords(42)).toBe('forty-two');
    expect(numberToWords(100)).toBe('one hundred');
    expect(numberToWords(123)).toBe('one hundred twenty-three');
  });
  it('handles thousands and millions', () => {
    expect(numberToWords(1000)).toBe('one thousand');
    expect(numberToWords(1234)).toBe('one thousand two hundred thirty-four');
    expect(numberToWords(1_234_567)).toBe('one million two hundred thirty-four thousand five hundred sixty-seven');
  });
});

describe('ordinalWords', () => {
  it('covers the irregular ordinals', () => {
    expect(ordinalWords(1)).toBe('first');
    expect(ordinalWords(2)).toBe('second');
    expect(ordinalWords(3)).toBe('third');
    expect(ordinalWords(5)).toBe('fifth');
    expect(ordinalWords(12)).toBe('twelfth');
    expect(ordinalWords(21)).toBe('twenty-first');
    expect(ordinalWords(100)).toBe('one hundredth');
    expect(ordinalWords(123)).toBe('one hundred twenty-third');
  });
});

describe('yearWords', () => {
  it('reads years the way people say them', () => {
    expect(yearWords(1984)).toBe('nineteen eighty-four');
    expect(yearWords(2024)).toBe('twenty twenty-four');
    expect(yearWords(2000)).toBe('two thousand');
    expect(yearWords(2005)).toBe('two thousand five');
    expect(yearWords(2010)).toBe('twenty ten');
    expect(yearWords(1905)).toBe('nineteen oh five');
    expect(yearWords(1900)).toBe('nineteen hundred');
    expect(yearWords(1066)).toBe('ten sixty-six');
  });
  it('refuses out-of-range years (falls back to cardinal)', () => {
    expect(yearWords(999)).toBe('');
    expect(yearWords(3000)).toBe('');
  });
});

describe('preprocessForSynthesis', () => {
  it('collapses stray whitespace and trims', () => {
    expect(preprocessForSynthesis('  Hello   world.\n\nNext sentence.  ')).toBe('Hello world. Next sentence.');
  });

  it('cleans repeated punctuation', () => {
    expect(preprocessForSynthesis('Wait!!!')).toBe('Wait!');
    expect(preprocessForSynthesis('Really?!?')).toBe('Really?');
    expect(preprocessForSynthesis('So... anyway.')).toBe('So… anyway.');
    expect(preprocessForSynthesis('Well,,, hmm.')).toBe('Well, hmm.');
  });

  it('separates glued sentences', () => {
    expect(preprocessForSynthesis('Hello.World')).toBe('Hello. World');
    expect(preprocessForSynthesis('Stop!Listen.')).toBe('Stop! Listen.');
  });

  it('expands plain numbers to words', () => {
    expect(preprocessForSynthesis('I bought 42 apples.')).toBe('I bought forty-two apples.');
    expect(preprocessForSynthesis('There were 1,234 guests.')).toBe('There were one thousand two hundred thirty-four guests.');
  });

  it('reads 4-digit numbers as years', () => {
    expect(preprocessForSynthesis('Born in 1984.')).toBe('Born in nineteen eighty-four.');
    expect(preprocessForSynthesis('The year 2024.')).toBe('The year twenty twenty-four.');
  });

  it('expands ordinals', () => {
    expect(preprocessForSynthesis('It is the 3rd of July.')).toBe('It is the third of July.');
    expect(preprocessForSynthesis('Finish 1st, then 21st.')).toBe('Finish first, then twenty-first.');
  });

  it('expands currency', () => {
    expect(preprocessForSynthesis('It costs $42.')).toBe('It costs forty-two dollars.');
    expect(preprocessForSynthesis('It costs $42.50.')).toBe('It costs forty-two dollars and fifty cents.');
    expect(preprocessForSynthesis('It costs $0.99.')).toBe('It costs ninety-nine cents.');
  });

  it('expands percentages', () => {
    expect(preprocessForSynthesis('Sales up 25%.')).toBe('Sales up twenty-five percent.');
  });

  it('expands decimals to point + spelled digits', () => {
    expect(preprocessForSynthesis('Pi is 3.14.')).toBe('Pi is three point one four.');
  });

  it('expands version strings digit by digit after the point', () => {
    expect(preprocessForSynthesis('Version 1.2.3 released.')).toBe('Version one point two point three released.');
  });

  it('expands clock times', () => {
    expect(preprocessForSynthesis('Meet at 3:30 PM.')).toBe('Meet at three thirty PM.');
    expect(preprocessForSynthesis('At 14:05 sharp.')).toBe('At fourteen five sharp.');
  });

  it('expands dates with a month name', () => {
    expect(preprocessForSynthesis('On March 5, 2024, we shipped.')).toBe('On March fifth, twenty twenty-four, we shipped.');
  });

  it('leaves numbers inside words and tokens untouched', () => {
    expect(preprocessForSynthesis('The MP3 and G7-VPN ran on iOS 17 and 5G.')).toBe(
      'The MP3 and G7-VPN ran on iOS seventeen and 5G.'
    );
  });

  it('keeps plain English text byte-for-byte', () => {
    const text = 'The quick brown fox jumps over the lazy dog.';
    expect(preprocessForSynthesis(text)).toBe(text);
  });

  it('respects expandNumbers:false', () => {
    expect(preprocessForSynthesis('42 apples', { expandNumbers: false })).toBe('42 apples');
  });

  it('respects normalizePunctuation:false (numbers still expand)', () => {
    expect(preprocessForSynthesis('Wait!!!  42', { normalizePunctuation: false })).toBe('Wait!!! forty-two');
  });
});
