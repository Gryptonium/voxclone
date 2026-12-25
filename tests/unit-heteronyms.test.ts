import { describe, expect, it } from 'vitest';
import { resolveHeteronym, resolveHeteronymsInText } from '@/lib/heteronyms';

describe('resolveHeteronym', () => {
  it('disambiguates "read" by tense', () => {
    expect(resolveHeteronym('She has read the report.', 'read')?.ipa).toBe('/rɛd/');
    expect(resolveHeteronym('I read it yesterday.', 'read')?.ipa).toBe('/rɛd/');
    expect(resolveHeteronym('I will read the report.', 'read')?.ipa).toBe('/riːd/');
    expect(resolveHeteronym('Read books every night.', 'read')?.ipa).toBe('/riːd/');
  });

  it('disambiguates "live" by part of speech', () => {
    expect(resolveHeteronym('They live in Boston.', 'live')?.ipa).toBe('/lɪv/');
    expect(resolveHeteronym('The live show starts now.', 'live')?.ipa).toBe('/laɪv/');
    expect(resolveHeteronym('We are going live.', 'live')?.ipa).toBe('/laɪv/');
  });

  it('disambiguates "lead" and "record"', () => {
    expect(resolveHeteronym('She will lead the team.', 'lead')?.ipa).toBe('/liːd/');
    expect(resolveHeteronym('Old lead pipes are dangerous.', 'lead')?.ipa).toBe('/lɛd/');
    expect(resolveHeteronym('Record the interview.', 'record')?.ipa).toBe('/rɪˈkɔːrd/');
    expect(resolveHeteronym('They set a world record.', 'record')?.ipa).toBe('/ˈrɛkərd/');
  });

  it('disambiguates "wind", "tear", "bass", and "bow"', () => {
    expect(resolveHeteronym('Wind the clock up.', 'wind')?.ipa).toBe('/waɪnd/');
    expect(resolveHeteronym('The wind blows hard.', 'wind')?.ipa).toBe('/wɪnd/');
    expect(resolveHeteronym('Tear the paper in half.', 'tear')?.ipa).toBe('/tɛər/');
    expect(resolveHeteronym('A tear rolled down her cheek.', 'tear')?.ipa).toBe('/tɪər/');
    expect(resolveHeteronym('He plays bass guitar.', 'bass')?.ipa).toBe('/beɪs/');
    expect(resolveHeteronym('She sang in a deep bass.', 'bass')?.ipa).toBe('/bæs/');
    expect(resolveHeteronym('Take a bow.', 'bow')?.ipa).toBe('/baʊ/');
    expect(resolveHeteronym('He wore a bow tie.', 'bow')?.ipa).toBe('/boʊ/');
  });

  it('returns null for ambiguous or unknown words (leave the model to read them)', () => {
    expect(resolveHeteronym('I read and write.', 'read')).toBeNull(); // ambiguous
    expect(resolveHeteronym('Read.', 'read')).toBeNull();
    expect(resolveHeteronym('The live was here.', 'live')).toBeNull();
    expect(resolveHeteronym('Not a heteronym at all.', 'giraffe')).toBeNull();
  });

  it('resolves every ambiguous occurrence in a sentence into a dictionary map', () => {
    const map = resolveHeteronymsInText('She has read the book and will read it live tomorrow.');
    expect(map.get('read')?.ipa).toBe('/rɛd/'); // first resolved occurrence's context
    expect(map.get('live')?.ipa).toBe('/laɪv/');
  });
});
