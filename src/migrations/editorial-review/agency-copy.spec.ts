import { AGENCY_COPY } from './agency-copy.content';
import { buildEditorialPlan } from './editorial-review.plan';
import { applyPlanInMemory, type ContentState } from '../publication-review/publication-review.plan';

it('updates the reviewed text once and preserves later CMS edits', () => {
  const state: ContentState = { projects: [], faqs: [], services: [], insights: [], testimonials: [], about: null, calculatorConfig: null };
  for (const review of AGENCY_COPY) {
    const doc = { _id: review.id, slug: review.key, ...review.guards, ...Object.fromEntries(
      Object.entries(review.fields).map(([key, field]) => [key, field.before]),
    ) };
    if (review.collection === 'about') state.about = doc;
    else if (review.collection === 'services' || review.collection === 'insights') state[review.collection]!.push(doc);
  }
  const plan = buildEditorialPlan(state, AGENCY_COPY);
  expect(plan.skipped).toEqual([]);
  expect(new Set(plan.changes.map(change => change.id)).size).toBe(AGENCY_COPY.length);
  applyPlanInMemory(state, plan);
  expect(buildEditorialPlan(state, AGENCY_COPY)).toMatchObject({ changes: [], skipped: [] });
  state.about!.story = 'A later revision';
  expect(buildEditorialPlan(state, AGENCY_COPY).skipped).toHaveLength(1);
});
