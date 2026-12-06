import { CASE_STUDIES } from './case-studies.content';

const BANNED_WORDS = [
  'seamless',
  'robust',
  'leverage',
  'cutting-edge',
  'state-of-the-art',
  'unlock',
  'revolutionize',
  'streamline',
  'game-changer',
  'delve',
];

describe('case study content', () => {
  it('has fourteen studies with unique, URL-safe slugs', () => {
    expect(CASE_STUDIES).toHaveLength(14);
    const slugs = CASE_STUDIES.map((c) => c.slug);
    expect(new Set(slugs).size).toBe(14);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('keeps the page title and meta description inside search snippet limits', () => {
    for (const c of CASE_STUDIES) {
      // The route renders "<name> Case Study | Weblaud LLC" (24 chars of suffix).
      expect(c.name.length + 24).toBeLessThanOrEqual(62);
      expect(c.description.length).toBeGreaterThanOrEqual(120);
      expect(c.description.length).toBeLessThanOrEqual(160);
    }
  });

  it('carries no outcome figures: illustrative studies must not claim results', () => {
    for (const c of CASE_STUDIES) {
      const claimText = [
        c.description,
        c.problem,
        c.solution,
        c.businessImpact,
      ].join(' ');
      expect(claimText).not.toMatch(/\d+\s?%/);
      expect(claimText).not.toMatch(/\$\s?\d/);
      expect(claimText).not.toMatch(
        /\b(cut|reduced|increased|saved|boosted|doubled)\b[^.]*\bby\b/i,
      );
    }
  });

  it('is fully populated and avoids boilerplate marketing words', () => {
    for (const c of CASE_STUDIES) {
      expect(c.featureList.length).toBeGreaterThanOrEqual(3);
      expect(c.techStack.length).toBeGreaterThanOrEqual(5);
      expect(c.problem.length).toBeGreaterThan(200);
      expect(c.solution.length).toBeGreaterThan(400);
      expect(c.businessImpact.length).toBeGreaterThan(80);
      const text = JSON.stringify(c).toLowerCase();
      for (const word of BANNED_WORDS) expect(text).not.toContain(word);
      expect(text).not.toContain('—');
    }
  });
});
