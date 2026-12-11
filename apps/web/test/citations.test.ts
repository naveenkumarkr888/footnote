import { describe, expect, it } from 'vitest';
import { citationNumber, linkCitations, pagesLabel } from '../src/lib/citations';

describe('linkCitations', () => {
  const valid = new Set([1, 2, 3]);

  it('turns known markers into citation links', () => {
    expect(linkCitations('Leave is 25 days [1].', valid)).toBe('Leave is 25 days [1](#cite-1).');
  });

  it('splits grouped markers into one link each', () => {
    expect(linkCitations('Both apply [1, 3].', valid)).toBe('Both apply [1](#cite-1)[3](#cite-3).');
  });

  it('leaves unknown numbers, existing links and code alone', () => {
    expect(linkCitations('See [7].', valid)).toBe('See [7].');
    expect(linkCitations('[1](https://example.com)', valid)).toBe('[1](https://example.com)');
    expect(linkCitations('Use `arr[1]` here [2].', valid)).toBe('Use `arr[1]` here [2](#cite-2).');
    expect(linkCitations('```\nx = a[1]\n```', valid)).toBe('```\nx = a[1]\n```');
  });

  it('ignores a marker that is still being streamed', () => {
    expect(linkCitations('The limit is [1', valid)).toBe('The limit is [1');
    expect(linkCitations('The limit is 【1', valid)).toBe('The limit is 【1');
  });

  it('reads the fullwidth brackets some models write while streaming', () => {
    expect(linkCitations('Leave is 25 days【1】【2†L3-L5】.', valid)).toBe('Leave is 25 days[1](#cite-1)[2](#cite-2).');
  });
});

describe('citation helpers', () => {
  it('reads the number from a citation link only', () => {
    expect(citationNumber('#cite-12')).toBe(12);
    expect(citationNumber('https://evil.example/#cite-1')).toBeNull();
    expect(citationNumber(undefined)).toBeNull();
  });

  it('labels pages', () => {
    expect(pagesLabel(4, 4)).toBe('p. 4');
    expect(pagesLabel(4, 6)).toBe('pp. 4-6');
    expect(pagesLabel(null, null)).toBeNull();
  });
});
