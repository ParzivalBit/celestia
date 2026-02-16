/**
 * electionalScoring.ts
 *
 * Deterministic scoring engine for Electional Astrology.
 * Identifies astrologically favorable days by analyzing transit-to-natal aspects.
 *
 * Architecture:
 * 1. Scope → defines base planetary weights (which planets matter for which life area)
 * 2. Activity → applies modifiers to those weights (fine-tuning)
 * 3. For each day in the timeline:
 *    a. Calculate transit positions for noon of that day
 *    b. Compute transit-to-natal aspects
 *    c. Score each aspect using weighted planet importance + aspect quality
 *    d. Sum → daily score (normalized 0-100)
 * 4. In relational mode: calculate for both charts, produce combined score
 */

import { calculateAstrologyData, calculateTransitAspects } from './astronomyMath';
import {
  AstrologyData,
  PlanetName,
  AspectType,
  PlanetAspect,
  UserProfile,
  ElectionalConfig,
  ElectionalDayScore,
  ElectionalResult,
  ElectionalScope,
  ElectionalTimeline,
  ELECTIONAL_TIMELINES,
} from '../types';

// ─── PLANETARY WEIGHT SYSTEM ─────────────────────────────────────────────────

/** Base importance of each planet for each life scope (0-10 scale) */
const SCOPE_PLANET_WEIGHTS: Record<ElectionalScope, Record<string, number>> = {
  work: {
    [PlanetName.Sun]: 7, [PlanetName.Mars]: 8, [PlanetName.Saturn]: 9,
    [PlanetName.Jupiter]: 7, [PlanetName.Mercury]: 6, [PlanetName.Venus]: 3,
    [PlanetName.Moon]: 4, [PlanetName.Pluto]: 5, [PlanetName.Uranus]: 4,
    [PlanetName.Neptune]: 2, [PlanetName.Chiron]: 2,
  },
  relationships: {
    [PlanetName.Venus]: 10, [PlanetName.Moon]: 8, [PlanetName.Mars]: 6,
    [PlanetName.Sun]: 5, [PlanetName.Jupiter]: 6, [PlanetName.Saturn]: 4,
    [PlanetName.Mercury]: 5, [PlanetName.Neptune]: 5, [PlanetName.Pluto]: 4,
    [PlanetName.Uranus]: 3, [PlanetName.Chiron]: 4,
  },
  family: {
    [PlanetName.Moon]: 10, [PlanetName.Saturn]: 7, [PlanetName.Sun]: 6,
    [PlanetName.Venus]: 6, [PlanetName.Jupiter]: 7, [PlanetName.Mars]: 4,
    [PlanetName.Mercury]: 5, [PlanetName.Pluto]: 5, [PlanetName.Neptune]: 4,
    [PlanetName.Uranus]: 3, [PlanetName.Chiron]: 4,
  },
  health: {
    [PlanetName.Mars]: 8, [PlanetName.Sun]: 8, [PlanetName.Moon]: 7,
    [PlanetName.Saturn]: 6, [PlanetName.Jupiter]: 5, [PlanetName.Venus]: 3,
    [PlanetName.Mercury]: 4, [PlanetName.Pluto]: 5, [PlanetName.Neptune]: 4,
    [PlanetName.Uranus]: 4, [PlanetName.Chiron]: 7,
  },
  study: {
    [PlanetName.Mercury]: 10, [PlanetName.Jupiter]: 8, [PlanetName.Saturn]: 6,
    [PlanetName.Sun]: 5, [PlanetName.Moon]: 5, [PlanetName.Uranus]: 5,
    [PlanetName.Mars]: 4, [PlanetName.Venus]: 3, [PlanetName.Neptune]: 4,
    [PlanetName.Pluto]: 3, [PlanetName.Chiron]: 3,
  },
  finance: {
    [PlanetName.Jupiter]: 10, [PlanetName.Venus]: 7, [PlanetName.Saturn]: 8,
    [PlanetName.Sun]: 6, [PlanetName.Mars]: 5, [PlanetName.Pluto]: 6,
    [PlanetName.Mercury]: 6, [PlanetName.Moon]: 4, [PlanetName.Uranus]: 4,
    [PlanetName.Neptune]: 3, [PlanetName.Chiron]: 2,
  },
  creativity: {
    [PlanetName.Venus]: 10, [PlanetName.Neptune]: 9, [PlanetName.Sun]: 7,
    [PlanetName.Moon]: 7, [PlanetName.Mercury]: 5, [PlanetName.Jupiter]: 5,
    [PlanetName.Uranus]: 6, [PlanetName.Mars]: 4, [PlanetName.Saturn]: 3,
    [PlanetName.Pluto]: 4, [PlanetName.Chiron]: 4,
  },
  travel: {
    [PlanetName.Jupiter]: 10, [PlanetName.Mercury]: 8, [PlanetName.Moon]: 6,
    [PlanetName.Mars]: 6, [PlanetName.Sun]: 5, [PlanetName.Uranus]: 6,
    [PlanetName.Venus]: 5, [PlanetName.Saturn]: 4, [PlanetName.Neptune]: 5,
    [PlanetName.Pluto]: 3, [PlanetName.Chiron]: 3,
  },
};

/** Activity modifiers: multipliers applied on top of scope weights */
const ACTIVITY_MODIFIERS: Record<string, Record<string, number>> = {
  // Work activities
  meeting:          { [PlanetName.Mercury]: 1.5, [PlanetName.Jupiter]: 1.3, [PlanetName.Mars]: 1.2 },
  negotiation:      { [PlanetName.Mercury]: 1.5, [PlanetName.Venus]: 1.4, [PlanetName.Jupiter]: 1.3 },
  project_launch:   { [PlanetName.Mars]: 1.5, [PlanetName.Sun]: 1.4, [PlanetName.Jupiter]: 1.3 },
  job_interview:    { [PlanetName.Mercury]: 1.5, [PlanetName.Sun]: 1.4, [PlanetName.Jupiter]: 1.3 },
  contract_signing: { [PlanetName.Saturn]: 1.5, [PlanetName.Mercury]: 1.4, [PlanetName.Jupiter]: 1.3 },
  presentation:     { [PlanetName.Mercury]: 1.5, [PlanetName.Sun]: 1.4, [PlanetName.Mars]: 1.2 },
  // Relationship activities
  first_date:       { [PlanetName.Venus]: 1.5, [PlanetName.Moon]: 1.3, [PlanetName.Mars]: 1.2 },
  proposal:         { [PlanetName.Venus]: 1.5, [PlanetName.Jupiter]: 1.4, [PlanetName.Sun]: 1.3 },
  wedding:          { [PlanetName.Venus]: 1.5, [PlanetName.Jupiter]: 1.5, [PlanetName.Saturn]: 1.3, [PlanetName.Moon]: 1.3 },
  important_talk:   { [PlanetName.Mercury]: 1.5, [PlanetName.Moon]: 1.4, [PlanetName.Venus]: 1.2 },
  reconciliation:   { [PlanetName.Venus]: 1.5, [PlanetName.Moon]: 1.4, [PlanetName.Chiron]: 1.4 },
  // Family activities
  family_meeting:   { [PlanetName.Moon]: 1.5, [PlanetName.Jupiter]: 1.3, [PlanetName.Venus]: 1.2 },
  moving:           { [PlanetName.Moon]: 1.5, [PlanetName.Mars]: 1.3, [PlanetName.Saturn]: 1.2 },
  birth_planning:   { [PlanetName.Moon]: 1.5, [PlanetName.Venus]: 1.4, [PlanetName.Jupiter]: 1.4 },
  inheritance:      { [PlanetName.Saturn]: 1.5, [PlanetName.Pluto]: 1.4, [PlanetName.Jupiter]: 1.3 },
  // Health activities
  surgery:          { [PlanetName.Mars]: 1.5, [PlanetName.Saturn]: 1.3, [PlanetName.Chiron]: 1.4 },
  therapy_start:    { [PlanetName.Chiron]: 1.5, [PlanetName.Moon]: 1.4, [PlanetName.Neptune]: 1.3 },
  diet_start:       { [PlanetName.Mars]: 1.4, [PlanetName.Moon]: 1.3, [PlanetName.Saturn]: 1.3 },
  detox:            { [PlanetName.Pluto]: 1.5, [PlanetName.Moon]: 1.3, [PlanetName.Neptune]: 1.3 },
  // Study activities
  exam:             { [PlanetName.Mercury]: 1.5, [PlanetName.Jupiter]: 1.4, [PlanetName.Saturn]: 1.2 },
  course_start:     { [PlanetName.Jupiter]: 1.5, [PlanetName.Mercury]: 1.4, [PlanetName.Sun]: 1.2 },
  thesis_defense:   { [PlanetName.Mercury]: 1.5, [PlanetName.Saturn]: 1.4, [PlanetName.Sun]: 1.3 },
  study_abroad:     { [PlanetName.Jupiter]: 1.5, [PlanetName.Mercury]: 1.3, [PlanetName.Uranus]: 1.3 },
  // Finance activities
  investment:       { [PlanetName.Jupiter]: 1.5, [PlanetName.Saturn]: 1.3, [PlanetName.Pluto]: 1.3 },
  business_start:   { [PlanetName.Jupiter]: 1.5, [PlanetName.Sun]: 1.4, [PlanetName.Mars]: 1.3 },
  loan_request:     { [PlanetName.Jupiter]: 1.5, [PlanetName.Saturn]: 1.4, [PlanetName.Venus]: 1.2 },
  real_estate:      { [PlanetName.Saturn]: 1.5, [PlanetName.Moon]: 1.3, [PlanetName.Jupiter]: 1.3 },
  // Creativity activities
  art_launch:       { [PlanetName.Venus]: 1.5, [PlanetName.Sun]: 1.4, [PlanetName.Neptune]: 1.3 },
  performance:      { [PlanetName.Sun]: 1.5, [PlanetName.Mars]: 1.3, [PlanetName.Venus]: 1.3 },
  writing_start:    { [PlanetName.Mercury]: 1.5, [PlanetName.Neptune]: 1.4, [PlanetName.Moon]: 1.3 },
  creative_collab:  { [PlanetName.Venus]: 1.4, [PlanetName.Mercury]: 1.3, [PlanetName.Jupiter]: 1.3 },
  // Travel activities
  trip_departure:   { [PlanetName.Jupiter]: 1.5, [PlanetName.Mercury]: 1.4, [PlanetName.Mars]: 1.2 },
  relocation:       { [PlanetName.Moon]: 1.5, [PlanetName.Saturn]: 1.4, [PlanetName.Jupiter]: 1.3 },
  adventure:        { [PlanetName.Mars]: 1.5, [PlanetName.Jupiter]: 1.4, [PlanetName.Uranus]: 1.3 },
  spiritual_retreat:{ [PlanetName.Neptune]: 1.5, [PlanetName.Moon]: 1.4, [PlanetName.Jupiter]: 1.3 },
};

// ─── ASPECT QUALITY SCORING ──────────────────────────────────────────────────

/** How much each aspect type contributes to favorability */
const ASPECT_QUALITY: Record<string, number> = {
  [AspectType.Trine]: 1.0,        // Very favorable
  [AspectType.Sextile]: 0.7,       // Favorable (opportunity)
  [AspectType.Conjunction]: 0.5,    // Neutral-to-positive (intensity, depends on planets)
  [AspectType.Square]: -0.7,        // Challenging (tension)
  [AspectType.Opposition]: -0.5,    // Challenging but with awareness
};

/** Planets whose conjunction is especially challenging */
const HARD_CONJUNCTION_PLANETS = new Set([
  PlanetName.Saturn, PlanetName.Pluto, PlanetName.Mars,
]);

/** Orb factor: tighter aspects have stronger influence (linear decay) */
function orbDecay(orb: number, maxOrb: number = 8): number {
  return Math.max(0, 1 - orb / maxOrb);
}

// ─── RETROGRADE PENALTY ──────────────────────────────────────────────────────

/** Scope-specific retrograde penalties */
const RETROGRADE_PENALTIES: Record<string, Record<ElectionalScope, number>> = {
  [PlanetName.Mercury]: {
    work: -12, relationships: -6, family: -6, health: -4,
    study: -15, finance: -10, creativity: -5, travel: -12,
  },
  [PlanetName.Venus]: {
    work: -4, relationships: -15, family: -8, health: -3,
    study: -3, finance: -8, creativity: -10, travel: -5,
  },
  [PlanetName.Mars]: {
    work: -10, relationships: -8, family: -5, health: -12,
    study: -5, finance: -8, creativity: -5, travel: -10,
  },
  [PlanetName.Jupiter]: {
    work: -6, relationships: -4, family: -4, health: -3,
    study: -6, finance: -10, creativity: -3, travel: -8,
  },
  [PlanetName.Saturn]: {
    work: -8, relationships: -5, family: -6, health: -5,
    study: -5, finance: -8, creativity: -3, travel: -5,
  },
};

// ─── HOUSE BONUSES ───────────────────────────────────────────────────────────

/** Relevant houses per scope: transits through these houses get bonuses */
const SCOPE_HOUSES: Record<ElectionalScope, number[]> = {
  work:          [6, 10, 2],
  relationships: [5, 7, 11],
  family:        [4, 10, 1],
  health:        [1, 6, 8],
  study:         [3, 9, 11],
  finance:       [2, 8, 10],
  creativity:    [5, 3, 11],
  travel:        [3, 9, 12],
};

// ─── CORE SCORING FUNCTION ───────────────────────────────────────────────────

/**
 * Score a single day's transit-to-natal aspects for an individual.
 * Returns raw score (can be negative) and breakdown items.
 */
function scoreDayForPerson(
  natalData: AstrologyData,
  transitData: AstrologyData,
  scope: ElectionalScope,
  activity: string,
  orbLimit: number = 6
): { rawScore: number; breakdown: ElectionalDayScore['breakdown'] } {

  const aspectTypes = [
    AspectType.Conjunction, AspectType.Opposition,
    AspectType.Square, AspectType.Trine, AspectType.Sextile,
  ];

  const crossAspects = calculateTransitAspects(
    natalData.planets,
    transitData.planets,
    orbLimit,
    aspectTypes
  );

  // Get effective weights (scope base × activity modifier)
  const baseWeights = SCOPE_PLANET_WEIGHTS[scope] || {};
  const actMods = ACTIVITY_MODIFIERS[activity] || {};

  const getWeight = (planet: string): number => {
    const base = baseWeights[planet] || 2;
    const mod = actMods[planet] || 1.0;
    return base * mod;
  };

  let rawScore = 0;
  const breakdown: ElectionalDayScore['breakdown']= [];

  // Score each transit-to-natal aspect
  for (const aspect of crossAspects) {
    const transitPlanet = aspect.planet2; // outer = transit
    const natalPlanet = aspect.planet1;   // inner = natal

    // Skip nodes and Lilith for scoring (too noisy)
    if ([PlanetName.TrueNode, PlanetName.MeanNode, PlanetName.Lilith].includes(transitPlanet as PlanetName)) continue;
    if ([PlanetName.TrueNode, PlanetName.MeanNode, PlanetName.Lilith].includes(natalPlanet as PlanetName)) continue;

    const transitWeight = getWeight(transitPlanet);
    const natalWeight = getWeight(natalPlanet);
    const combinedWeight = (transitWeight + natalWeight) / 2;

    let quality = ASPECT_QUALITY[aspect.type] || 0;

    // Conjunction special handling: hard planets make it negative
    if (aspect.type === AspectType.Conjunction) {
      if (HARD_CONJUNCTION_PLANETS.has(transitPlanet as PlanetName)) {
        quality = -0.3;
      } else {
        quality = 0.6;
      }
    }

    const orbFactor = orbDecay(aspect.orb, orbLimit);
    const influence = quality * combinedWeight * orbFactor * 3; // Scale factor

    rawScore += influence;

    const description = `${transitPlanet} in transito ${aspect.type} ${natalPlanet} natale (orb ${aspect.orb.toFixed(1)}°)`;

    breakdown.push({
      planet: transitPlanet,
      aspect: aspect.type,
      natalTarget: natalPlanet,
      influence: Math.round(influence * 10) / 10,
      description,
    });
  }

  // Retrograde penalties for key transiting planets
  for (const tp of transitData.planets) {
    if (tp.isRetrograde && RETROGRADE_PENALTIES[tp.name]) {
      const penalty = RETROGRADE_PENALTIES[tp.name][scope] || 0;
      if (penalty !== 0) {
        const weight = getWeight(tp.name) / 10; // Normalize 0-1
        const scaledPenalty = penalty * weight;
        rawScore += scaledPenalty;

        if (Math.abs(scaledPenalty) > 1) {
          breakdown.push({
            planet: tp.name,
            aspect: 'Retrogrado',
            natalTarget: '-',
            influence: Math.round(scaledPenalty * 10) / 10,
            description: `${tp.name} retrogrado (${scope})`,
          });
        }
      }
    }
  }

  // House bonus: transiting planets in scope-relevant natal houses
  const scopeHouses = SCOPE_HOUSES[scope] || [];
  for (const tp of transitData.planets) {
    if (scopeHouses.includes(tp.house)) {
      const weight = getWeight(tp.name);
      const bonus = weight * 0.3;
      rawScore += bonus;
    }
  }

  // Sort breakdown by absolute influence (most impactful first)
  breakdown.sort((a, b) => Math.abs(b.influence) - Math.abs(a.influence));

  return { rawScore, breakdown: breakdown.slice(0, 8) }; // Keep top 8 factors
}

// ─── NORMALIZATION ───────────────────────────────────────────────────────────

/**
 * Normalize raw scores across all days to 0-100 scale.
 * Uses min-max normalization with padding to avoid extremes.
 */
function normalizeScores(rawScores: number[]): number[] {
  if (rawScores.length === 0) return [];

  const min = Math.min(...rawScores);
  const max = Math.max(...rawScores);
  const range = max - min;

  if (range === 0) return rawScores.map(() => 50);

  // Map to 10-95 range (avoid absolute 0 or 100)
  return rawScores.map(s => {
    const normalized = ((s - min) / range) * 85 + 10;
    return Math.round(normalized);
  });
}

// ─── MAIN CALCULATION FUNCTION ───────────────────────────────────────────────

export function calculateElectionalResults(
  config: ElectionalConfig,
  userProfile: UserProfile,
  partnerProfile?: UserProfile | null
): ElectionalResult {
  const timelineDef = ELECTIONAL_TIMELINES.find(t => t.id === config.timeline);
  const totalDays = timelineDef?.days || 30;

  const aspectSettings = {
    orb: 6,
    activeAspects: [
      AspectType.Conjunction, AspectType.Opposition,
      AspectType.Square, AspectType.Trine, AspectType.Sextile,
    ],
  };

  // Pre-calculate natal chart (doesn't change)
  const userNatal = calculateAstrologyData(
    userProfile.birthDate,
    userProfile.birthLocation.latitude,
    userProfile.birthLocation.longitude,
    aspectSettings
  );

  let partnerNatal: AstrologyData | null = null;
  if (config.mode === 'relational' && partnerProfile) {
    partnerNatal = calculateAstrologyData(
      partnerProfile.birthDate,
      partnerProfile.birthLocation.latitude,
      partnerProfile.birthLocation.longitude,
      aspectSettings
    );
  }

  // Calculate for each day
  const now = new Date();
  const startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1); // Start from tomorrow

  interface RawDayData {
    date: string;
    userRaw: number;
    partnerRaw: number;
    combinedRaw: number;
    userBreakdown: ElectionalDayScore['breakdown'];
    partnerBreakdown: ElectionalDayScore['breakdown'];
  }

  const rawDays: RawDayData[] = [];

  for (let i = 0; i < totalDays; i++) {
    const dayDate = new Date(startDate);
    dayDate.setDate(startDate.getDate() + i);

    // Use noon of the day for transit positions (stable daily snapshot)
    const noonDate = new Date(dayDate.getFullYear(), dayDate.getMonth(), dayDate.getDate(), 12, 0, 0);

    const transitData = calculateAstrologyData(
      noonDate,
      userProfile.birthLocation.latitude,
      userProfile.birthLocation.longitude,
      aspectSettings
    );

    // Score for user
    const userResult = scoreDayForPerson(
      userNatal,
      transitData,
      config.scope,
      config.activity
    );

    let partnerRaw = 0;
    let partnerBreakdown: ElectionalDayScore['breakdown'] = [];

    // Score for partner (if relational)
    if (config.mode === 'relational' && partnerNatal && partnerProfile) {
      const partnerTransit = calculateAstrologyData(
        noonDate,
        partnerProfile.birthLocation.latitude,
        partnerProfile.birthLocation.longitude,
        aspectSettings
      );

      const partnerResult = scoreDayForPerson(
        partnerNatal,
        partnerTransit,
        config.scope,
        config.activity
      );

      partnerRaw = partnerResult.rawScore;
      partnerBreakdown = partnerResult.breakdown;
    }

    // Combined score logic:
    // Weighted average (60% user, 40% partner) with divergence penalty
    let combinedRaw = userResult.rawScore;
    if (config.mode === 'relational' && partnerNatal) {
      const avg = userResult.rawScore * 0.6 + partnerRaw * 0.4;
      const divergence = Math.abs(userResult.rawScore - partnerRaw);
      // Penalize if scores diverge significantly (one good, one bad)
      const divergencePenalty = divergence * 0.15;
      combinedRaw = avg - divergencePenalty;
    }

    const dateStr = `${dayDate.getFullYear()}-${String(dayDate.getMonth() + 1).padStart(2, '0')}-${String(dayDate.getDate()).padStart(2, '0')}`;

    rawDays.push({
      date: dateStr,
      userRaw: userResult.rawScore,
      partnerRaw,
      combinedRaw,
      userBreakdown: userResult.breakdown,
      partnerBreakdown,
    });
  }

  // Normalize all scores to 0-100
  const userNormalized = normalizeScores(rawDays.map(d => d.userRaw));
  const partnerNormalized = config.mode === 'relational' && partnerNatal
    ? normalizeScores(rawDays.map(d => d.partnerRaw))
    : [];
  const combinedNormalized = normalizeScores(rawDays.map(d => d.combinedRaw));

  // Build final day scores
  const dailyScores: ElectionalDayScore[] = rawDays.map((day, idx) => {
    const isRelational = config.mode === 'relational' && partnerNatal;

    // Merge breakdowns for combined view
    const mergedBreakdown = isRelational
      ? [...day.userBreakdown, ...day.partnerBreakdown].sort((a, b) => Math.abs(b.influence) - Math.abs(a.influence)).slice(0, 8)
      : day.userBreakdown;

    const topFactors = mergedBreakdown
      .filter(b => Math.abs(b.influence) > 1)
      .slice(0, 3)
      .map(b => b.description);

    return {
      date: day.date,
      score: combinedNormalized[idx],
      userScore: userNormalized[idx],
      partnerScore: isRelational ? partnerNormalized[idx] : undefined,
      combinedScore: isRelational ? combinedNormalized[idx] : undefined,
      breakdown: mergedBreakdown,
      topFactors,
    };
  });

  // Find top 3 dates
  const topDates = [...dailyScores]
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  return {
    config,
    dailyScores,
    topDates,
    calculatedAt: new Date().toISOString(),
  };
}

// ─── UTILITY: Format results for AI chat context ─────────────────────────────

export function formatElectionalResultsForAI(result: ElectionalResult): string {
  const lines: string[] = [];

  lines.push(`=== ELECTIONAL ANALYSIS RESULTS ===`);
  lines.push(`Scope: ${result.config.scope}`);
  lines.push(`Activity: ${result.config.activity}`);
  lines.push(`Mode: ${result.config.mode}`);
  lines.push(`Timeline: ${result.config.timeline} (${result.dailyScores.length} days)`);
  lines.push('');

  lines.push('TOP 3 RECOMMENDED DATES:');
  result.topDates.forEach((td, idx) => {
    const dateObj = new Date(td.date + 'T12:00:00');
    const formatted = dateObj.toLocaleDateString('it-IT', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    lines.push(`\n#${idx + 1}: ${formatted}`);
    lines.push(`  Score: ${td.score}/100`);

    if (result.config.mode === 'relational') {
      lines.push(`  User Score: ${td.userScore}/100`);
      lines.push(`  Partner Score: ${td.partnerScore}/100`);
      lines.push(`  Combined Score: ${td.combinedScore}/100`);
    }

    lines.push(`  Key Factors:`);
    td.breakdown.slice(0, 5).forEach(b => {
      const sign = b.influence > 0 ? '+' : '';
      lines.push(`    ${sign}${b.influence}: ${b.description}`);
    });
  });

  // Score distribution summary
  const scores = result.dailyScores.map(d => d.score);
  const avg = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  const favorable = scores.filter(s => s >= 65).length;
  const challenging = scores.filter(s => s < 40).length;

  lines.push(`\nSCORE DISTRIBUTION SUMMARY:`);
  lines.push(`  Average: ${avg}/100`);
  lines.push(`  Favorable days (≥65): ${favorable}`);
  lines.push(`  Challenging days (<40): ${challenging}`);
  lines.push(`  Neutral days: ${scores.length - favorable - challenging}`);

  return lines.join('\n');
}
