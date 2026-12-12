import { getBuildingByCodeOrName } from './domain.ts';

/**
 * Lost ↔ Found match scoring.
 *
 * Candidates must already share the category (the server pre-filters on it).
 * The score then rewards: same building, nearby event dates, and shared words
 * in the title/description. A candidate needs at least MATCH_SCORE_THRESHOLD
 * points, so "same category" alone is never enough to alert someone.
 */
export interface MatchableItem {
  title: string;
  description: string;
  building: string;
  eventAt: string;
}

export const MATCH_SCORE_THRESHOLD = 3;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'was', 'were', 'are', 'has', 'have', 'had', 'its',
  'not', 'but', 'you', 'your', 'our', 'near', 'left', 'lost', 'found', 'item', 'one', 'some', 'very',
  'ang', 'mga', 'yung', 'nung', 'kay', 'may', 'ako', 'siya', 'lang', 'din', 'rin', 'naman', 'para', 'nasa',
  'plm', 'room', 'floor', 'around', 'inside', 'beside', 'color', 'colour', 'please', 'contact', 'thanks',
]);

export function tokenizeForMatch(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of text.toLowerCase().normalize('NFKD').split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw) || /^\d+$/.test(raw)) continue;
    // Light plural folding: "keys" ↔ "key", "glasses" stays (ends in "ss").
    const word = raw.length > 3 && raw.endsWith('s') && !raw.endsWith('ss') ? raw.slice(0, -1) : raw;
    tokens.add(word);
  }
  return tokens;
}

export interface MatchScore {
  score: number;
  sameBuilding: boolean;
  daysApart: number | null;
  sharedWords: string[];
}

export function scoreItemMatch(a: MatchableItem, b: MatchableItem): MatchScore {
  let score = 0;

  const sameBuilding = getBuildingByCodeOrName(a.building).id === getBuildingByCodeOrName(b.building).id;
  if (sameBuilding) score += 2;

  const aMs = Date.parse(a.eventAt);
  const bMs = Date.parse(b.eventAt);
  let daysApart: number | null = null;
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    daysApart = Math.abs(aMs - bMs) / 86_400_000;
    if (daysApart <= 2) score += 2;
    else if (daysApart <= 7) score += 1;
    else if (daysApart > 30) score -= 1;
  }

  const aTitle = tokenizeForMatch(a.title);
  const bTitle = tokenizeForMatch(b.title);
  const aAll = tokenizeForMatch(`${a.title} ${a.description}`);
  const bAll = tokenizeForMatch(`${b.title} ${b.description}`);
  const shared = [...aAll].filter((w) => bAll.has(w));
  const sharedTitle = [...aTitle].filter((w) => bTitle.has(w));
  score += Math.min(3, shared.length) + Math.min(2, sharedTitle.length);

  return { score, sameBuilding, daysApart, sharedWords: shared.slice(0, 5) };
}

export function rankMatches<T extends MatchableItem>(
  target: MatchableItem,
  candidates: readonly T[],
  limit = 5,
  threshold = MATCH_SCORE_THRESHOLD
): Array<{ item: T; match: MatchScore }> {
  return candidates
    .map((item) => ({ item, match: scoreItemMatch(target, item) }))
    .filter((r) => r.match.score >= threshold)
    .sort((x, y) => y.match.score - x.match.score)
    .slice(0, limit);
}
