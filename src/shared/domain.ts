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
    pinX: 50,
    pinY: 50,
    coordsVerified: false,
  },
  {
    id: 'UAC',
    code: 'UAC',
    name: 'UNIV. ACTIVITY CENTER (UAC)',
    selectLabel: 'UNIV. ACTIVITY CENTER (UAC)',
    isMultiStory: true,
    pinX: 50,
    pinY: 50,
    coordsVerified: false,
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
    pinX: 50,
    pinY: 50,
    coordsVerified: false,
  },
  {
    id: 'TB',
    code: 'TB',
    name: 'TANGHALANG BAYAN (TB)',
    selectLabel: 'TANGHALANG BAYAN (TB)',
    isMultiStory: false,
    pinX: 50,
    pinY: 50,
    coordsVerified: false,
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
    pinX: 50,
    pinY: 50,
    coordsVerified: false,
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
    pinX: 50,
    pinY: 50,
    coordsVerified: false,
  },
  {
    id: 'GCA',
    code: 'GCA',
    name: 'GUSALING CORAZON AQUINO (GCA)',
    selectLabel: 'GUSALING CORAZON AQUINO (GCA)',
    isMultiStory: true,
    pinX: 50,
    pinY: 50,
    coordsVerified: false,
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
    pinX: 50,
    pinY: 50,
    coordsVerified: false,
  },
] as const;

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
] as const;

export type ItemCategory = (typeof ITEM_CATEGORIES)[number];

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

export function getLocationDisplayLabel(codeOrName: string): string {
  return getBuildingByCodeOrName(codeOrName).selectLabel;
}
