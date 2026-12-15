export interface PlmCollege {
  code: string;
  name: string;
  label: string;
}

export const PLM_COLLEGES: readonly PlmCollege[] = [
  { code: 'CISTM', name: 'College of Information & Systems Technology Management', label: 'CISTM — College of Information & Systems Technology Management' },
  { code: 'CTHM', name: 'College of Tourism and Hospitality Management', label: 'CTHM — College of Tourism and Hospitality Management' },
  { code: 'CHASS', name: 'College of Humanities and Social Science', label: 'CHASS — College of Humanities and Social Science' },
  { code: 'CASBE', name: 'College of Architecture and Sustainable Built Environments', label: 'CASBE — College of Architecture and Sustainable Built Environments' },
  { code: 'CM', name: 'College of Medicine', label: 'CM — College of Medicine' },
  { code: 'CN', name: 'College of Nursing', label: 'CN — College of Nursing' },
  { code: 'CPT', name: 'College of Physical Therapy', label: 'CPT — College of Physical Therapy' },
  { code: 'CE', name: 'College of Engineering', label: 'CE — College of Engineering' },
  { code: 'CS', name: 'College of Science', label: 'CS — College of Science' },
  { code: 'CA', name: 'College of Accountancy', label: 'CA — College of Accountancy' },
  { code: 'CED', name: 'College of Education', label: 'CED — College of Education' },
  { code: 'CBA', name: 'College of Business Administration', label: 'CBA — College of Business Administration' },
  { code: 'CL', name: 'College of Law', label: 'CL — College of Law' },
  { code: 'CPA', name: 'College of Public Administration', label: 'CPA — College of Public Administration' },
] as const;

export const VALID_COLLEGE_CODES = new Set(PLM_COLLEGES.map((c) => c.code));

/** Neutral avatar assigned to new accounts until they upload their own photo. */
export const DEFAULT_AVATAR_URL = '/assets/images/default-avatar.svg';
/** Neutral image shown when a report has no photo (never a real item photo, to avoid misleading owners). */
export const ITEM_PLACEHOLDER_IMAGE_URL = '/assets/images/item-placeholder.svg';

export const CAMPUS_MAP_ASSET_PATH = '/assets/aistudio/plm_campus_map_68568718.jpeg';

export interface PlmBuilding {
  id: string;
  code: string;
  name: string;
  selectLabel: string;
  isMultiStory: boolean;
  pinX: number;
  pinY: number;
  coordsVerified: boolean;
}

export const PLM_BUILDINGS: readonly PlmBuilding[] = [
  {
    id: 'PLM_FACADE',
    code: 'PLM_FACADE',
    name: 'PLM FACADE',
    selectLabel: 'PLM FACADE',
    isMultiStory: true,
    pinX: 24,
    pinY: 87,
    coordsVerified: true,
  },
  {
    id: 'UAC',
    code: 'UAC',
    name: 'UNIV. ACTIVITY CENTER (UAC)',
    selectLabel: 'UNIV. ACTIVITY CENTER (UAC)',
    isMultiStory: false,
    pinX: 33,
    pinY: 77,
    coordsVerified: true,
  },
  {
    id: 'RAJAH_SULAYMAN_GYM',
    code: 'RAJAH_SULAYMAN_GYM',
    name: 'RAJAH SULAYMAN GYM',
    selectLabel: 'RAJAH SULAYMAN GYM',
    isMultiStory: true,
    pinX: 79,
    pinY: 17,
    coordsVerified: true,
  },
  {
    id: 'GEE',
    code: 'GEE',
    name: 'GUSALING EJERCITO (GEE)',
    selectLabel: 'GUSALING EJERCITO (GEE)',
    isMultiStory: true,
    pinX: 22.5,
    pinY: 55,
    coordsVerified: true,
  },
  {
    id: 'TB',
    code: 'TB',
    name: 'TANGHALANG BAYAN (TB)',
    selectLabel: 'TANGHALANG BAYAN (TB)',
    isMultiStory: false,
    pinX: 46,
    pinY: 64,
    coordsVerified: true,
  },
  {
    id: 'GL',
    code: 'GL',
    name: 'GUSALING LACSON (GL)',
    selectLabel: 'GUSALING LACSON (GL)',
    isMultiStory: true,
    pinX: 61,
    pinY: 17,
    coordsVerified: true,
  },
  {
    id: 'CHAPEL',
    code: 'CHAPEL',
    name: 'UNIVERSITY CHAPEL',
    selectLabel: 'UNIVERSITY CHAPEL',
    isMultiStory: false,
    pinX: 23,
    pinY: 21,
    coordsVerified: true,
  },
  {
    id: 'GA',
    code: 'GA',
    name: 'GUSALING ATIENZA (GA)',
    selectLabel: 'GUSALING ATIENZA (GA)',
    isMultiStory: true,
    pinX: 17,
    pinY: 58,
    coordsVerified: true,
  },
  {
    id: 'CANTEEN',
    code: 'CANTEEN',
    name: 'UNIVERSITY CANTEEN',
    selectLabel: 'UNIVERSITY CANTEEN',
    isMultiStory: false,
    pinX: 57,
    pinY: 82,
    coordsVerified: true,
  },
  {
    id: 'GV',
    code: 'GV',
    name: 'GUSALING VILLEGAS (GV)',
    selectLabel: 'GUSALING VILLEGAS (GV)',
    isMultiStory: true,
    pinX: 50,
    pinY: 90,
    coordsVerified: true,
  },
  {
    id: 'GK',
    code: 'GK',
    name: 'GUSALING KATIPUNAN (GK)',
    selectLabel: 'GUSALING KATIPUNAN (GK)',
    isMultiStory: true,
    pinX: 73,
    pinY: 78,
    coordsVerified: true,
  },
  {
    id: 'JAA',
    code: 'JAA',
    name: 'JUSTO ALBERT AUDITORIUM (JAA)',
    selectLabel: 'JUSTO ALBERT AUDITORIUM (JAA)',
    isMultiStory: false,
    pinX: 51,
    pinY: 17,
    coordsVerified: true,
  },
  {
    id: 'GAZEBO',
    code: 'GAZEBO',
    name: 'GAZEBO (1 - 20)',
    selectLabel: 'GAZEBO (1 - 20)',
    isMultiStory: false,
    pinX: 56,
    pinY: 32,
    coordsVerified: true,
  },
  {
    id: 'GCA',
    code: 'GCA',
    name: 'GUSALING CORAZON AQUINO (GCA)',
    selectLabel: 'GUSALING CORAZON AQUINO (GCA)',
    isMultiStory: true,
    pinX: 45,
    pinY: 95,
    coordsVerified: true,
  },
  {
    id: 'GB',
    code: 'GB',
    name: 'GUSALING BAGATSING (GB)',
    selectLabel: 'GUSALING BAGATSING (GB)',
    isMultiStory: true,
    pinX: 82,
    pinY: 51,
    coordsVerified: true,
  },
  {
    id: 'PLM_FIELD',
    code: 'PLM_FIELD',
    name: 'PLM FIELD',
    selectLabel: 'PLM FIELD',
    isMultiStory: false,
    pinX: 56,
    pinY: 51,
    coordsVerified: true,
  },
  {
    // For paths, parking, gates and anywhere else that is not a listed building. The person types a
    // landmark instead. pinX/pinY here (map centre, inside the field) mean "no exact spot was marked".
    id: 'OTHER_SPOT',
    code: 'OTHER_SPOT',
    name: 'OTHER SPOT ON CAMPUS',
    selectLabel: 'OTHER SPOT ON CAMPUS',
    isMultiStory: false,
    pinX: 50,
    pinY: 50,
    coordsVerified: false,
  },
] as const;

export const OTHER_SPOT_CODE = 'OTHER_SPOT';
export const LANDMARK_MIN = 3;
export const LANDMARK_MAX = 140;

/** Item name (listing title) length limits, shared by the report form and the API. */
export const ITEM_TITLE_MIN = 2;
export const ITEM_TITLE_MAX = 50;

/** True for the "Other spot on campus" location, which is described by a typed landmark. */
export function isOtherSpot(building: string | null | undefined): boolean {
  return building === OTHER_SPOT_CODE;
}

/**
 * Whether a saved pin marks a real spot. Listed buildings always do. An "Other spot" only does when
 * the person clicked the map; its default (map centre) lies inside the field, so a real unlisted
 * click can never equal it.
 */
export function hasExactPin(item: { building: string; pinX: number; pinY: number }): boolean {
  if (!isOtherSpot(item.building)) return true;
  return !(item.pinX === 50 && item.pinY === 50);
}

export const LEGACY_LOCATION_ALIASES: Record<string, string> = {
  gv: 'GV',
  'gusaling villegas': 'GV',
  'gusaling villegas (gv)': 'GV',
  gk: 'GK',
  'gusaling katipunan': 'GK',
  'gusaling katipunan (gk)': 'GK',
  gl: 'GL',
  'gusaling lacson': 'GL',
  'gusaling lacson (gl)': 'GL',
  gb: 'GB',
  'gusaling bagatsing': 'GB',
  'gusaling bagatsing (gb)': 'GB',
  ga: 'GA',
  'gusaling atienza': 'GA',
  'gusaling atienza (ga)': 'GA',
  gee: 'GEE',
  'gusaling ejercito': 'GEE',
  'gusaling emilio ejercito': 'GEE',
  'gusaling ejercito (gee)': 'GEE',
  gca: 'GCA',
  'gusaling corazon aquino': 'GCA',
  'gusaling corazon aquino (gca)': 'GCA',
  uac: 'UAC',
  library: 'UAC',
  'plm library': 'UAC',
  'univ. activity center': 'UAC',
  'univ. activity center (uac)': 'UAC',
  'university activity center': 'UAC',
  gym: 'RAJAH_SULAYMAN_GYM',
  'plm gym': 'RAJAH_SULAYMAN_GYM',
  'rajah sulayman gym': 'RAJAH_SULAYMAN_GYM',
  'raja sulayman gym': 'RAJAH_SULAYMAN_GYM',
  canteen: 'CANTEEN',
  'plm canteen / open grounds': 'CANTEEN',
  'university canteen': 'CANTEEN',
  gates: 'PLM_FACADE',
  'gates 1-3': 'PLM_FACADE',
  'gates 1–3': 'PLM_FACADE',
  'plm main gate': 'PLM_FACADE',
  'plm facade': 'PLM_FACADE',
  auditorium: 'JAA',
  jaa: 'JAA',
  'justo albert auditorium': 'JAA',
  'justo albert auditorium (gv)': 'JAA',
  'justo albert auditorium (jaa)': 'JAA',
  tb: 'TB',
  'tanghalang bayan': 'TB',
  'tanghalang bayan (tb)': 'TB',
  chapel: 'CHAPEL',
  'university chapel': 'CHAPEL',
  gazebo: 'GAZEBO',
  gazebos: 'GAZEBO',
  'gazebo (1 - 20)': 'GAZEBO',
  'plm field': 'PLM_FIELD',
  field: 'PLM_FIELD',
};

export const ITEM_CATEGORIES = [
  'IDs & Cards',
  'Electronics',
  'Tumblers',
  'Wallets & Bags',
  'Books & Notes',
  'Accessories',
  'Other',
] as const;

export type ItemCategory = (typeof ITEM_CATEGORIES)[number];

/** Category whose items carry a person-entered category name in `category_other`. */
export const OTHER_CATEGORY = 'Other';
export const CATEGORY_OTHER_MIN = 2;
export const CATEGORY_OTHER_MAX = 60;

/** Cleans the "Please specify" text: trims, collapses spaces; null when not usable. */
export function normalizeCategoryOther(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length < CATEGORY_OTHER_MIN || clean.length > CATEGORY_OTHER_MAX) return null;
  return clean;
}

/** What to show for an item's category: the specified name for "Other", else the category itself. */
export function getCategoryDisplayLabel(category: string, categoryOther?: string | null): string {
  if (category === OTHER_CATEGORY) return categoryOther?.trim() || OTHER_CATEGORY;
  return category;
}

export const DESK_LOCATIONS = ['Lost & Found Desk'] as const;

export const FLOOR_LEVELS = [
  'Ground Floor',
  '2nd Floor',
  '3rd Floor',
  '4th Floor',
  '5th Floor',
] as const;

export const SAFE_MEETUP_CHIPS = [
  { label: 'Lost & Found Desk', message: 'Let us meet at the Lost & Found Desk.' },
  { label: 'GUSALING VILLEGAS (GV)', message: 'Can we meet at GUSALING VILLEGAS (GV)?' },
  { label: 'UNIV. ACTIVITY CENTER (UAC)', message: 'Can we meet at UNIV. ACTIVITY CENTER (UAC)?' },
  { label: 'UNIVERSITY CANTEEN', message: 'Can we meet at UNIVERSITY CANTEEN?' },
  { label: 'PLM FACADE', message: 'Can we meet near PLM FACADE?' },
] as const;

/**
 * Clickable area of each location on the campus map image (percent of width/height),
 * traced from the labelled buildings on CAMPUS_MAP_ASSET_PATH. Used to keep the dropdown,
 * the marker and the saved location in step.
 */
export const BUILDING_MAP_ZONES: Readonly<Record<string, { x1: number; y1: number; x2: number; y2: number }>> = {
  CHAPEL: { x1: 18, y1: 13, x2: 30, y2: 31 },
  GA: { x1: 12.5, y1: 35, x2: 17.5, y2: 85 },
  GEE: { x1: 17.5, y1: 32, x2: 27.5, y2: 78 },
  PLM_FACADE: { x1: 17, y1: 78, x2: 30, y2: 95 },
  UAC: { x1: 26, y1: 66, x2: 41.5, y2: 90 },
  TB: { x1: 39, y1: 54, x2: 52.5, y2: 74 },
  PLM_FIELD: { x1: 40, y1: 34, x2: 71, y2: 72 },
  GAZEBO: { x1: 41, y1: 29, x2: 71, y2: 36 },
  JAA: { x1: 49.5, y1: 13, x2: 52.5, y2: 20 },
  GL: { x1: 52, y1: 7, x2: 72, y2: 25 },
  RAJAH_SULAYMAN_GYM: { x1: 72, y1: 6, x2: 87, y2: 28 },
  GB: { x1: 78, y1: 29, x2: 87, y2: 70 },
  GK: { x1: 62.5, y1: 70, x2: 86, y2: 86 },
  CANTEEN: { x1: 53, y1: 79, x2: 62, y2: 87 },
  GV: { x1: 25, y1: 86, x2: 82, y2: 93 },
  GCA: { x1: 25, y1: 93, x2: 85, y2: 100 },
};

/** Floors a person may choose for a location: none for single-level places. */
export function getFloorOptions(building: PlmBuilding): readonly string[] {
  return building.isMultiStory ? FLOOR_LEVELS : [];
}

export function isPinInsideBuilding(building: PlmBuilding, pinX: number, pinY: number): boolean {
  if (building.code === OTHER_SPOT_CODE) {
    // Any point on the map that is not inside a listed building.
    return pinX >= 0 && pinX <= 100 && pinY >= 0 && pinY <= 100 && findBuildingAtPin(pinX, pinY) === null;
  }
  const z = BUILDING_MAP_ZONES[building.code];
  return Boolean(z && pinX >= z.x1 && pinX <= z.x2 && pinY >= z.y1 && pinY <= z.y2);
}

/**
 * The listed location under a point on the map, or null for paths, parking and other
 * unlisted spots. Overlapping outlines resolve to the smallest (most specific) one.
 */
export function findBuildingAtPin(pinX: number, pinY: number): PlmBuilding | null {
  let best: PlmBuilding | null = null;
  let bestArea = Infinity;
  for (const b of PLM_BUILDINGS) {
    const z = BUILDING_MAP_ZONES[b.code];
    if (!z || !isPinInsideBuilding(b, pinX, pinY)) continue;
    const area = (z.x2 - z.x1) * (z.y2 - z.y1);
    if (area < bestArea) {
      best = b;
      bestArea = area;
    }
  }
  return best;
}

/** Exact lookup (code, name, label or known alias) with no fallback; null for unknown input. */
export function findBuilding(input: string): PlmBuilding | null {
  const norm = input.trim().toLowerCase();
  if (!norm) return null;
  const aliasId = LEGACY_LOCATION_ALIASES[norm];
  if (aliasId) return PLM_BUILDINGS.find((b) => b.id === aliasId) ?? null;
  return (
    PLM_BUILDINGS.find(
      (b) =>
        b.id.toLowerCase() === norm ||
        b.code.toLowerCase() === norm ||
        b.name.toLowerCase() === norm ||
        b.selectLabel.toLowerCase() === norm
    ) ?? null
  );
}

export function getCollegeByCode(code: string): PlmCollege {
  return PLM_COLLEGES.find((c) => c.code === code) ?? PLM_COLLEGES[0];
}

export function getBuildingByCodeOrName(input: string): PlmBuilding {
  const norm = input.trim().toLowerCase();
  const aliasId = LEGACY_LOCATION_ALIASES[norm];
  if (aliasId) {
    const matched = PLM_BUILDINGS.find((b) => b.id === aliasId);
    if (matched) return matched;
  }
  return (
    PLM_BUILDINGS.find(
      (b) =>
        b.id.toLowerCase() === norm ||
        b.code.toLowerCase() === norm ||
        b.name.toLowerCase() === norm ||
        b.selectLabel.toLowerCase() === norm
    ) ?? PLM_BUILDINGS.find((b) => b.id === 'GV')!
  );
}

/**
 * The landmark worth showing next to a location. When no landmark was given the server stores the
 * place's own name, and repeating it ("UAC • UAC") adds nothing, so that returns ''.
 */
export function getDistinctLandmark(building: string, landmark: string | null | undefined): string {
  const text = (landmark ?? '').trim();
  if (!text) return '';
  const b = findBuilding(building);
  if (b && [b.selectLabel, b.name, b.code].some((v) => v.toLowerCase() === text.toLowerCase())) return '';
  return text;
}

export function getLocationDisplayLabel(codeOrName: string): string {
  return getBuildingByCodeOrName(codeOrName).selectLabel;
}

/**
 * The floor to show for a stored location, or null when it should be hidden: places
 * with a single level (like UAC) never show a floor, even on older records that saved one.
 */
export function getDisplayFloor(buildingCode: string | null | undefined, floor: string | null | undefined): string | null {
  if (!floor) return null;
  const building = buildingCode ? findBuilding(buildingCode) : null;
  if (building && !building.isMultiStory) return null;
  return floor;
}
