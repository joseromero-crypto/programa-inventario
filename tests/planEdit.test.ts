// "Editar plan activo" and the draft session of a tab.
import { afterEach, describe, expect, it } from 'vitest';
import { draftShown, draftsOpen, endDraftSession, openDrafts, showDraft } from '../src/lib/draftSession';
import { editOf, planChanges } from '../src/lib/plan/edit';
import type { ViewPlan, ViewUnit } from '../src/lib/plan/model';

const unit = (id: number, unitKey: string, movedFrom?: number): ViewUnit => ({ id, unitKey, unitKind: 'shelf', layer: 'rotation', load: 1, skuCount: 1, looseCount: 0, positiveEst: 1, walkRank: id, moved: movedFrom !== undefined, ...(movedFrom !== undefined ? { movedFrom } : {}) });
const plan = (days: Record<string, ViewUnit[]>, params = {}): ViewPlan => ({
  id: 1, status: 'active', hubSlug: 'mh-prueba', cycleNo: 1, cycleStart: '2026-12-07', cycleWeeks: 4, generatorVersion: 'hoja-1', report: {} as ViewPlan['report'], params, createdAt: null, activatedAt: null,
  slots: Object.entries(days).map(([k, units]) => ({ week: 3, globalWeek: 7, day: k.slice(0, 10), role: k.slice(11) as 'aux_inv', capacity: 10, extra: false, notes: [], units })),
});
const active = plan({ '2026-12-21 aux_inv': [unit(1, 'A-1')], '2026-12-22 aux_inv': [unit(2, 'A-2'), unit(3, 'A-3')], '2026-12-23 lider_am': [] });

describe('planChanges', () => {
  const draft = (over: Record<string, ViewUnit[]>) => plan(over, { edit_of: 1 });
  it('lists only what was moved here, and says when its day passed', () => {
    const d = draft({ '2026-12-21 aux_inv': [], '2026-12-22 aux_inv': [unit(12, 'A-2')], '2026-12-23 lider_am': [unit(11, 'A-1', 1), unit(13, 'A-3', 3)] });
    expect(planChanges(active, d, '2026-12-21').map((c) => [c.unitKey, c.from.day, c.to.role, c.applies])).toEqual([['A-1', '2026-12-21', 'lider_am', true], ['A-3', '2026-12-22', 'lider_am', true]]);
    expect(planChanges(active, d, '2026-12-22').map((c) => c.applies)).toEqual([false, true]);
  });
  it('moved and moved back is no change', () => {
    expect(planChanges(active, draft({ '2026-12-22 aux_inv': [unit(12, 'A-2', 2)] }), '2026-12-21')).toEqual([]);
  });
  it('knows a copy of the active plan from a draft of its own', () => {
    expect([editOf(draft({})), editOf(active), editOf(null)]).toEqual([1, null, null]);
  });
});

describe('draft session', () => {
  afterEach(endDraftSession);
  it('opens one hub at a time and ends all at once', () => {
    openDrafts('mh-a');
    openDrafts('mh-b');
    expect([draftsOpen('mh-a'), draftsOpen('mh-b')]).toEqual([false, true]);
    showDraft({ hub_slug: 'mh-b', display_name: 'B' });
    endDraftSession();
    expect([draftsOpen('mh-b'), draftShown()]).toEqual([false, null]);
  });
});
