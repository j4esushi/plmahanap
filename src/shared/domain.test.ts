import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDisplayFloor,
  DESK_LOCATIONS,
  PLM_COLLEGES,
  PLM_BUILDINGS,
  getBuildingByCodeOrName,
} from './domain.ts';
import {
  isValidEmail,
  normalizeEmail,
  maskPrintedIdName,
  formatAutoArchiveCountdown,
  isOver72HoursUnclaimed,
  generateTicketId,
  generateClaimCode,
  generateListingReportCode,
  generateChatFlagCode,
} from './masking.ts';
import { describePasswordIssues, getPasswordIssues } from './password.ts';
import {
  filterItems,
  computePlatformAnalytics,
  type PublicItemDTO,
} from './filters.ts';
import {
  isValidHandoverPinFormat,
  resolveClaimParticipants,
  getVisibleHandoverPin,
  validateHandoverPinAttempt,
  computeHandoverCompletionMeta,
} from './handover.ts';

function makeItem(overrides: Partial<PublicItemDTO> = {}): PublicItemDTO {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    ticketId: 'PLM-FND-0142',
    userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    reporterNickname: 'R. Villanueva',
    reporterCollege: 'CE',
    reporterVerified: true,
    type: 'found',
    status: 'unclaimed',
    title: 'Blue Hydro Flask 32oz',
    category: 'Tumblers',
    building: 'GV',
    buildingLabel: 'GUSALING VILLEGAS (GV)',
    floor: '3rd Floor',
    landmark: 'Near Rm 304',
    pinX: 50,
    pinY: 90,
    eventAt: '2026-12-07T02:00:00.000Z',
    description: 'Cobalt blue water bottle',
    distinguishingDetails: null,
    custody: 'surrendered',
    deskLocation: 'Lost & Found Desk',
    handoverNotes: 'Left with desk attendant',
    idNameMask: null,
    hasSecurityQuestion: false,
    securityQuestion: null,
    photoUrl: '/assets/images/hydro-flask.jpg',
    isPrivacyBlurred: false,
    photoBlurredForViewer: false,
    autoArchivesAt: '2027-01-18T00:00:00.000Z',
    purgePhotoAt: null,
    pickedUpByLabel: null,
    pickedUpAt: null,
    createdAt: '2026-12-07T02:00:00.000Z',
    updatedAt: '2026-12-07T02:00:00.000Z',
    ...overrides,
  };
}

test('accepts any valid email provider and rejects malformed addresses', () => {
  for (const ok of [
    'mcsantos2023@plm.edu.ph',
    'MCSANTOS@PLM.EDU.PH ',
    'juan@gmail.com',
    'maria@yahoo.com',
    'user@outlook.com',
    'user@hotmail.com',
    'first.last+tag@school.edu.ph',
    'student@proton.me',
    'someone@icloud.com',
    'dev@sub.mail.company.co.uk',
    'name@my-school.education',
    'o\'brien@example.org',
    'user@example.xn--p1ai',
  ]) {
    assert.equal(isValidEmail(ok), true, ok);
  }
  for (const bad of ['no-at-sign', 'a@b', '@gmail.com', 'juan@', 'juan@@gmail.com', 'ju an@gmail.com', '.juan@gmail.com', 'juan..x@gmail.com', `${'a'.repeat(65)}@gmail.com`, 'juan@gmail', 'juan@gmail.c', 'juan@-gmail.com', 'juan@gmail-.com', 'juan@gmail..com', 'juan@gmail.com.', 'juan@gm_ail.com', 'juan@gmail.123', '<juan@gmail.com>']) {
    assert.equal(isValidEmail(bad), false, bad);
  }
  assert.equal(normalizeEmail('  Juan@Gmail.COM '), 'juan@gmail.com');
});

test('password policy needs length, an uppercase letter, a number and a symbol', () => {
  assert.deepEqual(getPasswordIssues('Abcdef1!'), []);
  assert.equal(describePasswordIssues('Abcdef1!'), null);
  assert.deepEqual(getPasswordIssues('abcdefgh').length, 3);
  assert.match(String(describePasswordIssues('abcdefg1!')), /uppercase/);
  assert.match(String(describePasswordIssues('Abcdefgh!')), /number/);
  assert.match(String(describePasswordIssues('Abcdefgh1')), /special character/);
  assert.match(String(describePasswordIssues('Ab1!')), /8 characters/);
  assert.match(String(describePasswordIssues(`A1!${'a'.repeat(130)}`)), /at most 128/);
});

test('auto-masks printed names on found IDs into initials + college acronym', () => {
  assert.equal(maskPrintedIdName('Maria Clara Santos', 'CISTM'), 'M. C. S. • CISTM');
  assert.equal(maskPrintedIdName('juan dela cruz', 'CE'), 'J. D. C. • CE');
  assert.equal(maskPrintedIdName('', 'CISTM'), 'M. C. S. • CISTM');
});

test('detects 72-hour unclaimed reminder for sensitive With-Finder IDs and wallets', () => {
  const now = Date.parse('2026-12-07T12:00:00.000Z');
  const fourDaysAgo = new Date(now - 96 * 3600 * 1000).toISOString();
  const oneDayAgo = new Date(now - 24 * 3600 * 1000).toISOString();

  assert.equal(isOver72HoursUnclaimed(fourDaysAgo, 'unclaimed', 'with_finder', 'Wallets & Bags', now), true);
  assert.equal(isOver72HoursUnclaimed(oneDayAgo, 'unclaimed', 'with_finder', 'Wallets & Bags', now), false);
  assert.equal(isOver72HoursUnclaimed(fourDaysAgo, 'unclaimed', 'surrendered', 'Wallets & Bags', now), false);
  assert.equal(isOver72HoursUnclaimed(fourDaysAgo, 'unclaimed', 'with_finder', 'Tumblers', now), false);
});

test('formats ticket IDs, claim codes, and archive countdowns', () => {
  assert.equal(generateTicketId('found', 142), 'PLM-FND-0142');
  assert.equal(generateTicketId('lost', 89), 'PLM-LST-0089');
  assert.equal(generateClaimCode(71, 2026), 'CLM-2026-071');
  // Codes default to the current year instead of a hardcoded one.
  const year = new Date().getFullYear();
  assert.equal(generateClaimCode(5), `CLM-${year}-005`);
  assert.equal(generateListingReportCode(88), `RPT-${year}-088`);
  assert.equal(generateListingReportCode(7, 2027), 'RPT-2027-007');
  assert.equal(generateChatFlagCode(19), 'CHAT-FLG-019');

  const now = Date.parse('2026-12-07T00:00:00.000Z');
  const inTenDays = new Date(now + 10 * 86400 * 1000).toISOString();
  assert.equal(formatAutoArchiveCountdown(inTenDays, now), 'Auto-archives in 10d');
});

test('contains all 14 PLM colleges and all 16 canonical campus locations plus "Other spot on campus" with legacy alias mapping', () => {
  assert.equal(PLM_COLLEGES.length, 14);
  assert.equal(PLM_BUILDINGS.length, 17);
  assert.deepEqual([...DESK_LOCATIONS], ['Lost & Found Desk']);
  assert.equal(getBuildingByCodeOrName('Gusaling Villegas').code, 'GV');
  assert.equal(getBuildingByCodeOrName('GK').name, 'GUSALING KATIPUNAN (GK)');
  assert.equal(getBuildingByCodeOrName('Library').code, 'UAC');
  assert.equal(getBuildingByCodeOrName('Gym').code, 'RAJAH_SULAYMAN_GYM');
  assert.equal(getBuildingByCodeOrName('Gates 1-3').code, 'PLM_FACADE');
});

test('filters items accurately by type, status, building, custody, category, and query', () => {
  const items: PublicItemDTO[] = [
    makeItem({ id: 'item-1', ticketId: 'PLM-FND-0142', type: 'found', status: 'unclaimed', building: 'GV', custody: 'surrendered', category: 'Tumblers' }),
    makeItem({ id: 'item-2', ticketId: 'PLM-LST-0089', type: 'lost', status: 'missing', title: 'Casio fx-991EX Calculator', building: 'GK', custody: null, category: 'Electronics' }),
    makeItem({ id: 'item-3', ticketId: 'PLM-FND-0124', type: 'found', status: 'returned', title: 'Navy Foldable Umbrella', building: 'PLM_FACADE', custody: 'surrendered', category: 'Accessories' }),
    makeItem({ id: 'item-4', ticketId: 'PLM-FND-0138', type: 'found', status: 'verification_pending', title: 'Brown Leather Wallet', building: 'CANTEEN', custody: 'with_finder', category: 'Wallets & Bags' }),
  ];

  assert.equal(filterItems(items, { status: 'active' }).length, 3);
  assert.equal(filterItems(items, { status: 'returned' }).length, 1);
  assert.equal(filterItems(items, { type: 'lost', status: 'active' }).length, 1);
  assert.equal(filterItems(items, { building: 'GK', status: 'active' }).length, 1);
  assert.equal(filterItems(items, { custody: 'With Finder', status: 'active' }).length, 1);
  assert.equal(filterItems(items, { query: 'casio', status: 'active' })[0]?.ticketId, 'PLM-LST-0089');
});

test('computes dynamic platform analytics across categories, buildings, and all 14 colleges', () => {
  const now = Date.parse('2026-12-07T15:00:00.000Z');
  const items: PublicItemDTO[] = [
    makeItem({ id: 'item-1', status: 'unclaimed', category: 'Tumblers', building: 'GV', reporterCollege: 'CE', createdAt: '2026-12-07T10:00:00.000Z' }),
    makeItem({ id: 'item-2', status: 'returned', category: 'Accessories', building: 'PLM_FACADE', reporterCollege: 'CISTM', createdAt: '2026-12-02T10:00:00.000Z' }),
  ];
  const users = [
    { id: 'user-1', college: 'CE', isVerified: true },
    { id: 'user-2', college: 'CISTM', isVerified: true },
    { id: 'user-3', college: 'CBA', isVerified: false },
  ];
  const claims = [{ id: 'claim-1', status: 'pending' }, { id: 'claim-2', status: 'returned' }];

  const analytics = computePlatformAnalytics(items, users, claims, now);
  assert.equal(analytics.totalActiveReports, 1);
  assert.equal(analytics.itemsReturnedCount, 1);
  assert.equal(analytics.recoveryRatePct, 50);
  assert.equal(analytics.verifiedUsersCount, 2);
  assert.equal(analytics.activeClaimsCount, 1);
  assert.equal(analytics.buildingHotspots.length, 17);
  assert.equal(analytics.collegeStats.length, 14);
  assert.equal(analytics.collegeStats.find((c) => c.code === 'CISTM')?.recoveredCount, 1);
});

test('enforces 4-digit Handover PIN owner-only visibility, finder validation, and 7-day purge metadata', () => {
  assert.equal(isValidHandoverPinFormat('4829'), true);
  assert.equal(isValidHandoverPinFormat('0192'), true);
  assert.equal(isValidHandoverPinFormat('482'), false);
  assert.equal(isValidHandoverPinFormat('48ab'), false);

  const posterId = '11111111-1111-4111-8111-111111111111';
  const claimantId = '22222222-2222-4222-8222-222222222222';

  // Found item ownership claim: poster is finder, claimant is owner
  assert.deepEqual(resolveClaimParticipants('ownership_claim', posterId, claimantId), {
    ownerUserId: claimantId,
    finderUserId: posterId,
  });
  // Lost item found match: poster is owner, claimant is finder
  assert.deepEqual(resolveClaimParticipants('found_match', posterId, claimantId), {
    ownerUserId: posterId,
    finderUserId: claimantId,
  });

  // Only owner sees approved PIN; finder gets null; non-approved gets null
  assert.equal(getVisibleHandoverPin({ claimStatus: 'approved', decryptedPin: '4829', viewerIsOwner: true }), '4829');
  assert.equal(getVisibleHandoverPin({ claimStatus: 'approved', decryptedPin: '4829', viewerIsOwner: false }), null);
  assert.equal(getVisibleHandoverPin({ claimStatus: 'revoked', decryptedPin: '4829', viewerIsOwner: true }), null);

  // PIN submission requires Finder role, exact match, and respects max attempt lockouts
  assert.equal(
    validateHandoverPinAttempt({ hasStoredPinHash: true, pinMatched: true, enteredPin: '4829', viewerIsFinder: false }).ok,
    false
  );
  assert.equal(
    validateHandoverPinAttempt({ hasStoredPinHash: true, pinMatched: false, enteredPin: '0000', viewerIsFinder: true }).ok,
    false
  );
  assert.equal(
    validateHandoverPinAttempt({ hasStoredPinHash: true, pinMatched: true, enteredPin: '', viewerIsFinder: true }).ok,
    false
  );
  assert.equal(
    validateHandoverPinAttempt({ hasStoredPinHash: true, pinMatched: true, enteredPin: '4829', viewerIsFinder: true, attemptsCount: 5 }).ok,
    false
  );
  assert.equal(
    validateHandoverPinAttempt({ hasStoredPinHash: true, pinMatched: true, enteredPin: '4829', viewerIsFinder: true }).ok,
    true
  );

  // Custody log picks the Owner user ID and sets +7d purge schedule
  const nowMs = Date.parse('2026-12-08T00:00:00.000Z');
  const metaFound = computeHandoverCompletionMeta({ kind: 'ownership_claim', itemPosterId: posterId, claimantUserId: claimantId, nowMs });
  assert.equal(metaFound.pickedUpByUserId, claimantId);
  assert.equal(metaFound.pickedUpAtIso, '2026-12-08T00:00:00.000Z');
  assert.equal(metaFound.purgePhotoAtIso, '2026-12-15T00:00:00.000Z');

  const metaLost = computeHandoverCompletionMeta({ kind: 'found_match', itemPosterId: posterId, claimantUserId: claimantId, nowMs });
  assert.equal(metaLost.pickedUpByUserId, posterId);
});

test('single-level places never display a floor, even on legacy records', () => {
  assert.equal(getDisplayFloor('UAC', 'Ground Floor'), null);
  assert.equal(getDisplayFloor('UNIV. ACTIVITY CENTER (UAC)', 'Ground Floor'), null);
  assert.equal(getDisplayFloor('PLM_FACADE', '2nd Floor'), '2nd Floor');
  assert.equal(getDisplayFloor('UAC', null), null);
});
