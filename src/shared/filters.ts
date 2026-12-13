import { PLM_BUILDINGS, PLM_COLLEGES, ITEM_CATEGORIES, getBuildingByCodeOrName } from './domain.ts';

export type ReportType = 'lost' | 'found';
export type ItemStatus =
  | 'unclaimed'
  | 'missing'
  | 'verification_pending'
  | 'claim_approved'
  | 'returned'
  | 'closed'
  | 'archived';
export type CustodyType = 'with_finder' | 'surrendered';

export interface PublicItemDTO {
  id: string;
  ticketId: string;
  userId: string;
  reporterNickname: string;
  reporterCollege: string;
  reporterVerified: boolean;
  type: ReportType;
  status: ItemStatus;
  title: string;
  category: string;
  /** Person-entered category name when `category` is "Other". */
  categoryOther?: string | null;
  /** Category to display: the specified name for "Other", else the category. */
  categoryLabel?: string;
  building: string;
  buildingLabel?: string;
  floor: string | null;
  landmark: string;
  pinX: number;
  pinY: number;
  eventAt: string;
  description: string;
  distinguishingDetails: string | null;
  custody: CustodyType | null;
  deskLocation: string | null;
  handoverNotes: string | null;
  idNameMask: string | null;
  hasSecurityQuestion: boolean;
  securityQuestion: string | null;
  photoUrl: string | null;
  isPrivacyBlurred: boolean;
  photoBlurredForViewer: boolean;
  autoArchivesAt: string;
  purgePhotoAt: string | null;
  pickedUpByLabel: string | null;
  pickedUpAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ItemFilterQuery {
  type?: 'all' | 'lost' | 'found';
  status?: 'all' | 'active' | 'returned';
  category?: string;
  building?: string;
  custody?: 'all' | 'With Finder' | 'Surrendered' | 'with_finder' | 'surrendered';
  query?: string;
}

export function isItemActiveStatus(status: ItemStatus): boolean {
  return status === 'unclaimed' || status === 'missing' || status === 'verification_pending' || status === 'claim_approved';
}

export function filterItems(items: readonly PublicItemDTO[], filters: ItemFilterQuery): PublicItemDTO[] {
  const q = (filters.query ?? '').trim().toLowerCase();
  const type = filters.type ?? 'all';
  const status = filters.status ?? 'active';
  const category = filters.category ?? 'all';
  const building = filters.building ?? 'all';
  const targetBuildingCode = building !== 'all' ? getBuildingByCodeOrName(building).code : 'all';
  const custody = filters.custody ?? 'all';

  return items.filter((item) => {
    if (item.status === 'archived') return false;
    if (type !== 'all' && item.type !== type) return false;
    if (status === 'active' && !isItemActiveStatus(item.status)) return false;
    if (status === 'returned' && item.status !== 'returned' && item.status !== 'closed') return false;
    if (category !== 'all' && item.category !== category) return false;
    const itemBld = getBuildingByCodeOrName(item.building);
    if (targetBuildingCode !== 'all' && itemBld.code !== targetBuildingCode) return false;

    if (custody !== 'all') {
      const normalizedCustody = custody === 'With Finder' || custody === 'with_finder' ? 'with_finder' : 'surrendered';
      if (item.custody !== normalizedCustody) return false;
    }

    if (q) {
      const haystack = `${item.title} ${item.ticketId} ${item.landmark} ${item.building} ${itemBld.selectLabel} ${item.category} ${item.categoryOther ?? ''} ${item.description}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export interface AnalyticsUserRow {
  id: string;
  college: string;
  isVerified: boolean;
}

export interface AnalyticsClaimRow {
  id: string;
  status: string;
}

export interface PlatformAnalytics {
  totalActiveReports: number;
  newTodayCount: number;
  activeClaimsCount: number;
  itemsReturnedCount: number;
  recoveryRatePct: number;
  verifiedUsersCount: number;
  categoryBreakdown: Array<{ category: string; count: number; percentage: number }>;
  buildingHotspots: Array<{ label: string; code: string; count: number }>;
  collegeStats: Array<{ code: string; userCount: number; recoveredCount: number }>;
}

export function computePlatformAnalytics(
  items: readonly PublicItemDTO[],
  users: readonly AnalyticsUserRow[],
  claims: readonly AnalyticsClaimRow[],
  nowMs = Date.now()
): PlatformAnalytics {
  const activeItems = items.filter((i) => isItemActiveStatus(i.status));
  const returnedItems = items.filter((i) => i.status === 'returned' || i.status === 'closed');
  const todayStart = new Date(nowMs);
  todayStart.setHours(0, 0, 0, 0);
  const newTodayCount = items.filter((i) => Date.parse(i.createdAt) >= todayStart.getTime()).length;
  const activeClaimsCount = claims.filter((c) => c.status === 'pending' || c.status === 'approved').length;

  const totalNonArchived = activeItems.length + returnedItems.length;
  const recoveryRatePct = totalNonArchived > 0 ? Math.round((returnedItems.length / totalNonArchived) * 100) : 0;

  const verifiedUsers = users.filter((u) => u.isVerified);

  const catCounts = new Map<string, number>();
  for (const cat of ITEM_CATEGORIES) catCounts.set(cat, 0);
  for (const item of items) {
    if (item.status !== 'archived') {
      catCounts.set(item.category, (catCounts.get(item.category) ?? 0) + 1);
    }
  }
  const totalForCat = Math.max(1, [...catCounts.values()].reduce((a, b) => a + b, 0));
  const categoryBreakdown = [...catCounts.entries()]
    .map(([category, count]) => ({
      category,
      count,
      percentage: Math.round((count / totalForCat) * 100),
    }))
    .sort((a, b) => b.count - a.count);

  const buildingHotspots = PLM_BUILDINGS.map((b) => ({
    label: b.selectLabel,
    code: b.code,
    count: items.filter((i) => i.status !== 'archived' && getBuildingByCodeOrName(i.building).code === b.code).length,
  })).sort((a, b) => b.count - a.count);

  const userByIdCollege = new Map<string, string>();
  for (const u of users) userByIdCollege.set(u.id, u.college);

  const collegeStats = PLM_COLLEGES.map((col) => ({
    code: col.code,
    userCount: verifiedUsers.filter((u) => u.college === col.code).length,
    recoveredCount: returnedItems.filter(
      (i) => i.reporterCollege === col.code || userByIdCollege.get(i.userId) === col.code
    ).length,
  }));

  return {
    totalActiveReports: activeItems.length,
    newTodayCount,
    activeClaimsCount,
    itemsReturnedCount: returnedItems.length,
    recoveryRatePct,
    verifiedUsersCount: verifiedUsers.length,
    categoryBreakdown,
    buildingHotspots,
    collegeStats,
  };
}
