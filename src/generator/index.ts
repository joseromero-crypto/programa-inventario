// Public surface of the plan generator (pure, no I/O, deterministic).
export { generate, priorityDays, priorityList, GENERATOR_VERSION } from './generate';
export { tierSource, parseTiers, countedTier, compareTiers } from './tiers';
export { normalize } from './normalize';
export { COLD_HALVES, COLD_ROOM } from './layers/coldRoom';
export { ruleIsEmpty, ruleMatches, tierTags } from './layers/priority';
export type { PriorityList, PriorityRack, PrioritySku } from './layers/priority';
export type { Normalized } from './normalize';
export { rankHighRotation } from './layers/highRotation';
export { buildMatcher, normalizeName, normalizeBarcode } from './match';
export { cutSequence, cutInto } from './cut';
export { aisleComparator, unitComparator, aisleJumps } from './order';
export type * from './types';
