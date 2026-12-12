import crypto from 'node:crypto';
import { db, recordAuditLog, recordCustodyLog } from './db.ts';
import { getEnv } from './env.ts';
import { encryptHandoverPin, hashHandoverPin, hashPassword } from './crypto.ts';
import { PLM_COLLEGES, getBuildingByCodeOrName } from '../src/shared/domain.ts';

export async function seedDatabaseIfEmpty(): Promise<void> {
  const env = getEnv();
  if (env.isProduction) {
    return;
  }

  const countRow = await db.prepare('SELECT COUNT(*) AS cnt FROM profiles').get<{ cnt: number | string }>();
  if (Number(countRow?.cnt ?? 0) > 0) return;

  const lock = await db
    .prepare(`INSERT INTO system_meta (key, value) VALUES ('seed_v2_supabase', 'done') ON CONFLICT (key) DO NOTHING`)
    .run();
  if (lock.changes === 0) return;

  const now = Date.now();
  const daysAgo = (d: number, hoursOffset = 0) => new Date(now - d * 86400000 - hoursOffset * 3600000).toISOString();
  const daysFromNow = (d: number) => new Date(now + d * 86400000).toISOString();
  const defaultPassword = env.seedDemoPassword || 'PlmStudent2026!';
  const pwHash = hashPassword(defaultPassword);

  const insertProfile = db.prepare(`
    INSERT INTO profiles (
      id, full_name, nickname, email, college, avatar_url, password_hash, role,
      is_verified, is_suspended, preferred_contact, notif_claim_updates, notif_smart_alerts,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLM Email & In-App Alerts', ?, ?, ?, ?)
  `);

  const makiId = crypto.randomUUID();
  const modId = crypto.randomUUID();
  const rafaelId = crypto.randomUUID();
  const juanId = crypto.randomUUID();
  const kikoId = crypto.randomUUID();
  const anonId = crypto.randomUUID();

  await insertProfile.run(makiId, 'Maria Clara Santos', 'Maki', 'mcsantos2023@plm.edu.ph', 'CISTM', '/assets/images/avatar-maki.jpg', pwHash, 'student', true, false, true, true, daysAgo(30), daysAgo(30));
  await insertProfile.run(modId, 'Marco Reyes', 'Marco Reyes', 'mreyes.mod@plm.edu.ph', 'CISTM', '/assets/images/avatar-maki.jpg', pwHash, 'moderator', true, false, true, true, daysAgo(60), daysAgo(60));
  await insertProfile.run(rafaelId, 'Rafael Villanueva', 'R. Villanueva', 'rvillanueva2022@plm.edu.ph', 'CE', '/assets/images/avatar-maki.jpg', pwHash, 'student', true, false, true, true, daysAgo(28), daysAgo(28));
  await insertProfile.run(juanId, 'Juan Dela Cruz', 'Juan Dela Cruz', 'jdelacruz2023@plm.edu.ph', 'CISTM', '/assets/images/avatar-maki.jpg', pwHash, 'student', true, false, true, true, daysAgo(25), daysAgo(25));
  await insertProfile.run(kikoId, 'Kiko Villanueva', 'Kiko', 'krvillanueva2022@plm.edu.ph', 'CASBE', '/assets/images/avatar-maki.jpg', pwHash, 'student', true, false, true, true, daysAgo(24), daysAgo(24));
  await insertProfile.run(anonId, 'Andres Bautista', 'AnonUser', 'abautista2024@plm.edu.ph', 'CBA', '/assets/images/avatar-maki.jpg', pwHash, 'student', true, false, true, true, daysAgo(20), daysAgo(20));

  const otherColleges = PLM_COLLEGES.filter((c) => !['CISTM', 'CE', 'CASBE', 'CBA'].includes(c.code));
  const extraUserIds: Record<string, string> = {};
  for (let idx = 0; idx < otherColleges.length; idx += 1) {
    const col = otherColleges[idx];
    const uid = crypto.randomUUID();
    await insertProfile.run(
      uid,
      `Student ${col.code} Representative`,
      `${col.code}_Student`,
      `rep_${col.code.toLowerCase()}2024@plm.edu.ph`,
      col.code,
      '/assets/images/avatar-maki.jpg',
      pwHash,
      'student',
      true,
      false,
      true,
      true,
      daysAgo(15 - idx),
      daysAgo(15 - idx)
    );
    extraUserIds[col.code] = uid;
  }

  const insertItem = db.prepare(`
    INSERT INTO items (
      id, ticket_id, user_id, type, status, title, category, building, floor, landmark,
      pin_x, pin_y, event_at, description, distinguishing_details, custody,
      desk_location, handover_notes, id_printed_name, id_name_mask, security_question,
      photo_url, is_privacy_blurred, auto_archives_at, purge_photo_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const item142 = crypto.randomUUID();
  const item139 = crypto.randomUUID();
  const item089 = crypto.randomUUID();
  const item138 = crypto.randomUUID();
  const item084 = crypto.randomUUID();
  const item131 = crypto.randomUUID();
  const item079 = crypto.randomUUID();
  const item124 = crypto.randomUUID();
  const item135 = crypto.randomUUID();
  const item118 = crypto.randomUUID();
  const item115 = crypto.randomUUID();
  const item136 = crypto.randomUUID();

  const bGV = getBuildingByCodeOrName('GV');
  const bGK = getBuildingByCodeOrName('GK');
  const bCanteen = getBuildingByCodeOrName('CANTEEN');
  const bJAA = getBuildingByCodeOrName('JAA');
  const bUAC = getBuildingByCodeOrName('UAC');
  const bFacade = getBuildingByCodeOrName('PLM_FACADE');
  const bGB = getBuildingByCodeOrName('GB');
  const bGA = getBuildingByCodeOrName('GA');

  await insertItem.run(
    item142, 'PLM-FND-0142', rafaelId, 'found', 'unclaimed', 'Blue Hydro Flask 32oz', 'Tumblers',
    bGV.id, '3rd Floor', 'Near Rm 304', bGV.pinX, bGV.pinY, daysAgo(0, 2),
    'Cobalt blue insulated stainless steel water tumbler with a black straw lid. Left on the study bench outside Room 304.',
    null, 'surrendered', 'Lost & Found Desk', 'Left with the desk attendant at the Lost & Found Desk; logbook entry #LF-0142.',
    null, null, null, '/assets/images/hydro-flask.jpg', false, daysFromNow(42), null, daysAgo(0, 2), daysAgo(0, 2)
  );

  await insertItem.run(
    item139, 'PLM-FND-0139', rafaelId, 'found', 'verification_pending', 'Blue Hydro Flask 32oz (2F Bench)', 'Tumblers',
    bGV.id, '2nd Floor', 'Outside Room 204', bGV.pinX, bGV.pinY, daysAgo(0, 5),
    'Found on the hallway bench outside Room 204 after the 9:00 AM class. Answer the hidden security question to verify ownership.',
    null, 'with_finder', null, null, null, null,
    'What sticker or initials are written near the base or under the cap?',
    '/assets/images/hydro-flask.jpg', false, daysFromNow(43), null, daysAgo(0, 5), daysAgo(0, 4)
  );

  await insertItem.run(
    item089, 'PLM-LST-0089', juanId, 'lost', 'missing', 'Casio fx-991EX Calculator', 'Electronics',
    bGK.id, '3rd Floor', 'Room 304', bGK.pinX, bGK.pinY, daysAgo(1),
    'Black Casio ClassWiz scientific calculator left inside the desk tray after engineering math quiz.',
    'Small scratch on the rear battery cover and JDC label inside the slide case.',
    null, null, null, null, null, null, '/assets/images/casio-calculator.jpg', false, daysFromNow(41), null, daysAgo(1), daysAgo(1)
  );

  await insertItem.run(
    item138, 'PLM-FND-0138', makiId, 'found', 'claim_approved', 'Brown Leather Wallet (with PLM ID)', 'Wallets & Bags',
    bCanteen.id, null, 'University Canteen Patio', bCanteen.pinX, bCanteen.pinY, daysAgo(4),
    'Brown bifold leather wallet found on the outdoor bench near the canteen stalls. Contains a PLM student ID and transit card.',
    null, 'with_finder', null, null, 'Maria Clara Santos', 'M. C. S. • CISTM',
    'Name one card or receipt kept inside the inner sleeve.',
    '/assets/images/brown-wallet.jpg', true, daysFromNow(40), null, daysAgo(4), daysAgo(4)
  );

  await insertItem.run(
    item084, 'PLM-LST-0084', anonId, 'lost', 'missing', 'Wireless Earbuds & Case', 'Electronics',
    bJAA.id, null, 'Justo Albert Auditorium (JAA) Seating Row 3', bJAA.pinX, bJAA.pinY, daysAgo(2),
    'Matte white wireless earbuds charging case dropped near the third row during the student assembly.',
    'Tiny green scuff on the hinge and white USB-C lint plug.',
    null, null, null, null, null, null, '/assets/images/wireless-earbuds.jpg', false, daysFromNow(39), null, daysAgo(2), daysAgo(2)
  );

  await insertItem.run(
    item131, 'PLM-FND-0131', makiId, 'found', 'verification_pending', 'USB-C Laptop Charger 65W', 'Electronics',
    bGV.id, '2nd Floor', 'CET Computer Lab 2', bGV.pinX, bGV.pinY, daysAgo(2),
    'Black 65W GaN USB-C power adapter with braided cable left plugged into workstation #12.',
    null, 'with_finder', null, null, null, null,
    'What sticker or band holds the coiled cable together?',
    '/assets/images/usbc-charger.jpg', false, daysFromNow(40), null, daysAgo(2), daysAgo(1)
  );

  await insertItem.run(
    item079, 'PLM-LST-0079', makiId, 'lost', 'missing', 'CS Data Structures Notebook', 'Books & Notes',
    bUAC.id, '2nd Floor', 'UAC Study Hall', bUAC.pinX, bUAC.pinY, daysAgo(3),
    'Dark navy cloth-bound spiral notebook with black gel pen clipped to the rings. Contains exam review notes.',
    'Name written on inner cover page and sticky tabs along Chapters 4-6.',
    null, null, null, null, null, null, '/assets/images/spiral-notebook.jpg', false, daysFromNow(37), null, daysAgo(3), daysAgo(3)
  );

  await insertItem.run(
    item124, 'PLM-FND-0124', makiId, 'found', 'returned', 'Navy Foldable Umbrella', 'Accessories',
    bFacade.id, 'Ground Floor', 'PLM Facade Waiting Shed', bFacade.pinX, bFacade.pinY, daysAgo(5),
    'Compact navy blue umbrella with wooden handle found on the front entrance bench during rain.',
    null, 'surrendered', 'Lost & Found Desk', 'Turned over to Lost & Found Desk attendant after morning classes.',
    null, null, null, '/assets/images/navy-umbrella.jpg', false, daysFromNow(35), daysFromNow(2), daysAgo(5), daysAgo(5)
  );

  await insertItem.run(
    item135, 'PLM-FND-0135', kikoId, 'found', 'returned', 'Tortoiseshell Eyeglasses', 'Accessories',
    bGV.id, '2nd Floor', 'Room 201', bGV.pinX, bGV.pinY, daysAgo(9),
    'Tortoiseshell acetate frames found with gray felt pouch on the front lectern.',
    null, 'with_finder', null, null, null, null,
    'What color is the cleaning cloth inside the felt pouch?',
    '/assets/images/tortoiseshell-glasses.jpg', false, daysFromNow(30), daysFromNow(4), daysAgo(9), daysAgo(9)
  );

  await insertItem.run(
    item118, 'PLM-FND-0118', extraUserIds['CN'] ?? makiId, 'found', 'returned', 'PLM Student ID Lanyard', 'IDs & Cards',
    bGB.id, 'Ground Floor', 'Gusaling Bagatsing (GB) Lobby', bGB.pinX, bGB.pinY, daysAgo(18),
    'Navy blue PLM lanyard with protective horizontal card holder.',
    null, 'surrendered', 'Lost & Found Desk', 'Returned to verified student owner.',
    'Elena Mendoza', 'E. M. • CN', null, null, true, daysFromNow(20), daysFromNow(1), daysAgo(18), daysAgo(17)
  );

  await insertItem.run(
    item115, 'PLM-FND-0115', extraUserIds['CS'] ?? makiId, 'found', 'unclaimed', 'Graphing Pad & Steel Ruler', 'Books & Notes',
    bGA.id, '2nd Floor', 'Room 208 Drafting Table', bGA.pinX, bGA.pinY, daysAgo(1),
    'A4 engineering graphing pad with 30cm stainless steel ruler tucked inside.',
    null, 'surrendered', 'Lost & Found Desk', 'Left at Lost & Found Desk.',
    null, null, null, '/assets/images/graphing-pad.jpg', false, daysFromNow(44), null, daysAgo(1), daysAgo(1)
  );

  await insertItem.run(
    item136, 'PLM-FND-0136', rafaelId, 'found', 'claim_approved', 'Sony WH-1000XM4 Headphones', 'Electronics',
    bUAC.id, 'Ground Floor', 'UAC Lounge Area', bUAC.pinX, bUAC.pinY, daysAgo(1),
    'Matte black Sony over-ear wireless headphones with gray zip travel case.',
    null, 'with_finder', null, null, null, null,
    'What small charm or sticker is inside the zip pocket?',
    '/assets/images/sony-headphones.jpg', false, daysFromNow(42), null, daysAgo(1), daysAgo(0, 2)
  );

  const insertClaim = db.prepare(`
    INSERT INTO claims (
      id, claim_code, item_id, claimant_user_id, kind, status, security_answer,
      checklist_marks_own, checklist_verified_email, checklist_truthful,
      proof_photo_url, custody, desk_location, handover_pin_hash, handover_pin_encrypted, pin_attempts,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, true, true, true, ?, ?, ?, ?, ?, 0, ?, ?)
  `);

  const claim1 = crypto.randomUUID();
  const claimWallet = crypto.randomUUID();
  const claimMatch = crypto.randomUUID();
  const claimUsb = crypto.randomUUID();
  const claimHeadphones = crypto.randomUUID();
  const claimNotebookMatch = crypto.randomUUID();

  const walletPinHash = hashHandoverPin(claimWallet, '4829');
  const walletPinEnc = encryptHandoverPin(claimWallet, kikoId, '4829');
  const hpPinHash = hashHandoverPin(claimHeadphones, '7392');
  const hpPinEnc = encryptHandoverPin(claimHeadphones, makiId, '7392');

  await insertClaim.run(
    claim1, 'CLM-2026-091', item139, makiId, 'ownership_claim', 'pending',
    "PLM Computer Science Society sticker near the base and initials 'MCS' under the cap.",
    null, 'with_finder', null, null, null, daysAgo(0, 4), daysAgo(0, 4)
  );

  await insertClaim.run(
    claimWallet, 'CLM-2026-088', item138, kikoId, 'ownership_claim', 'approved',
    'Contains BEEP transit card and PLM CISTM library slip inside.',
    null, 'with_finder', null, walletPinHash, walletPinEnc, daysAgo(1), daysAgo(0, 1)
  );

  await insertClaim.run(
    claimMatch, 'CLM-2026-086', item089, makiId, 'found_match', 'pending',
    'Found under the desk in GUSALING KATIPUNAN (GK) Room 304 after the 1:00 PM class.',
    '/assets/images/casio-calculator.jpg', 'with_finder', null, null, null, daysAgo(1), daysAgo(1)
  );

  await insertClaim.run(
    claimUsb, 'CLM-2026-071', item131, juanId, 'ownership_claim', 'pending',
    'Black velcro cable tie with small silver marker dot.',
    null, 'with_finder', null, null, null, daysAgo(1), daysAgo(0, 5)
  );

  await insertClaim.run(
    claimHeadphones, 'CLM-2026-092', item136, makiId, 'ownership_claim', 'approved',
    'Blue CISTM lanyard charm tucked inside the mesh pocket.',
    null, 'with_finder', null, hpPinHash, hpPinEnc, daysAgo(0, 6), daysAgo(0, 1)
  );

  await insertClaim.run(
    claimNotebookMatch, 'CLM-2026-093', item079, rafaelId, 'found_match', 'pending',
    'Found your dark navy spiral notebook near the UNIV. ACTIVITY CENTER (UAC) Study Hall.',
    '/assets/images/spiral-notebook.jpg', 'with_finder', null, null, null, daysAgo(0, 3), daysAgo(0, 3)
  );

  // Handover records for the 2 approved claims
  const insertHandover = db.prepare(`
    INSERT INTO handover_records (id, item_id, claim_id, owner_user_id, finder_user_id, pin_hash, pin_encrypted, attempts_count, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'pending_pin', ?, ?)
  `);
  await insertHandover.run(crypto.randomUUID(), item138, claimWallet, kikoId, makiId, walletPinHash, walletPinEnc, daysAgo(1), daysAgo(0, 1));
  await insertHandover.run(crypto.randomUUID(), item136, claimHeadphones, makiId, rafaelId, hpPinHash, hpPinEnc, daysAgo(0, 6), daysAgo(0, 1));

  // Custody logs
  await recordCustodyLog({
    itemId: item142,
    actorUserId: rafaelId,
    action: 'surrendered_to_desk',
    custodyState: 'surrendered',
    deskLocation: 'Lost & Found Desk',
    notes: 'Left with the desk attendant at the Lost & Found Desk; logbook entry #LF-0142.',
  });
  await recordCustodyLog({
    itemId: item115,
    actorUserId: extraUserIds['CS'] ?? makiId,
    action: 'surrendered_to_desk',
    custodyState: 'surrendered',
    deskLocation: 'Lost & Found Desk',
    notes: 'Turned in from GUSALING ATIENZA (GA) Room 208.',
  });

  const insertConv = db.prepare(`
    INSERT INTO conversations (id, item_id, claim_id, owner_user_id, finder_user_id, is_flagged, flag_reason, flagged_by_user_id, flag_status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const convHydro = crypto.randomUUID();
  const convCalc = crypto.randomUUID();
  const convWallet = crypto.randomUUID();
  const convUsb = crypto.randomUUID();
  const convHeadphones = crypto.randomUUID();
  const convNotebook = crypto.randomUUID();

  await insertConv.run(convHydro, item139, claim1, makiId, rafaelId, false, null, null, 'none', daysAgo(0, 4), daysAgo(0, 1));
  await insertConv.run(convCalc, item089, claimMatch, juanId, makiId, false, null, null, 'none', daysAgo(1), daysAgo(0, 18));
  await insertConv.run(convWallet, item138, claimWallet, kikoId, makiId, true, "Extortion / Finder's Fee Demand", makiId, 'open', daysAgo(1), daysAgo(0, 12));
  await insertConv.run(convUsb, item131, claimUsb, juanId, makiId, false, null, null, 'none', daysAgo(1), daysAgo(0, 5));
  await insertConv.run(convHeadphones, item136, claimHeadphones, makiId, rafaelId, false, null, null, 'none', daysAgo(0, 6), daysAgo(0, 1));
  await insertConv.run(convNotebook, item079, claimNotebookMatch, makiId, rafaelId, false, null, null, 'none', daysAgo(0, 3), daysAgo(0, 2));

  const insertMsg = db.prepare(`
    INSERT INTO messages (id, conversation_id, sender_user_id, body, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  await insertMsg.run(crypto.randomUUID(), convHydro, makiId, 'Hi Rafael! I saw your found report for the Blue Hydro Flask at GUSALING VILLEGAS (GV) 2nd Floor. I think that is mine—I left it outside Room 204 after my 9 AM class.', true, daysAgo(0, 3));
  await insertMsg.run(crypto.randomUUID(), convHydro, rafaelId, 'Hi Maki! Happy to help. Can you confirm if there is any sticker or mark on the tumbler?', true, daysAgo(0, 2));
  await insertMsg.run(crypto.randomUUID(), convHydro, makiId, 'Yes! It has a small PLM Computer Science Society sticker near the base and my initials "MCS" under the cap.', true, daysAgo(0, 1.5));
  await insertMsg.run(crypto.randomUUID(), convHydro, rafaelId, 'Yes, it has the PLM CS sticker near the base! Let us arrange a safe campus meetup.', false, daysAgo(0, 1));

  await insertMsg.run(crypto.randomUUID(), convCalc, makiId, 'Hi Juan! I found a Casio fx-991EX calculator under the desk in GUSALING KATIPUNAN (GK) Room 304 after the 1:00 PM class.', true, daysAgo(1));
  await insertMsg.run(crypto.randomUUID(), convCalc, juanId, 'Thank you! Can we meet at GUSALING VILLEGAS (GV)?', false, daysAgo(0, 18));

  await insertMsg.run(crypto.randomUUID(), convWallet, kikoId, 'Hi Maki, I submitted verification for the Brown Leather Wallet.', true, daysAgo(1));
  await insertMsg.run(crypto.randomUUID(), convWallet, makiId, 'I approved your verification—let us meet at the Lost & Found Desk so you can share the Handover PIN.', true, daysAgo(0, 12));

  await insertMsg.run(crypto.randomUUID(), convUsb, juanId, 'Hi Maki! Verification answer submitted: "Black velcro cable tie with small silver marker dot."', false, daysAgo(0, 5));

  await insertMsg.run(crypto.randomUUID(), convHeadphones, makiId, 'Hi Rafael, I tucked a blue CISTM lanyard charm inside the zip pocket.', true, daysAgo(0, 4));
  await insertMsg.run(crypto.randomUUID(), convHeadphones, rafaelId, 'Verified! I approved your claim—meet me at UNIV. ACTIVITY CENTER (UAC) and show your 4-digit Handover PIN.', false, daysAgo(0, 1));

  await insertMsg.run(crypto.randomUUID(), convNotebook, rafaelId, 'Hi Maki, I found a dark navy spiral notebook near UNIV. ACTIVITY CENTER (UAC) Study Hall. Looks like yours!', false, daysAgo(0, 2));

  const insertNotif = db.prepare(`
    INSERT INTO notifications (id, user_id, kind, title, body, link_path, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  await insertNotif.run(
    crypto.randomUUID(), makiId, 'claim_approved', 'Finder approved your claim for Sony WH-1000XM4 Headphones',
    'Coordinate a safe campus meetup in Messages or pick up at the Lost & Found Desk.', '/messages', false, daysAgo(0, 0.25)
  );
  await insertNotif.run(
    crypto.randomUUID(), makiId, 'verification_pending', 'Claim PLM-FND-0139 is Verification Pending',
    'Finder R. Villanueva is reviewing your security question answer for Blue Hydro Flask 32oz.', '/claims', false, daysAgo(0, 2)
  );
  await insertNotif.run(
    crypto.randomUUID(), makiId, 'smart_match', 'Possible match found near UNIV. ACTIVITY CENTER (UAC)',
    'A spiral notebook/drafting pad was recently posted near your lost item report PLM-LST-0079.', '/browse', false, daysAgo(1)
  );
  await insertNotif.run(
    crypto.randomUUID(), makiId, 'returned', 'Navy Foldable Umbrella marked as Returned',
    'Thank you for helping a fellow PLMayer recover their belonging!', '/my-reports', true, daysAgo(5)
  );

  const insertModFlag = db.prepare(`
    INSERT INTO moderation_flags (id, report_code, target_type, item_id, conversation_id, reported_by_user_id, reason, notes, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
  `);

  await insertModFlag.run(
    crypto.randomUUID(), 'RPT-2026-089', 'listing', item139, null, rafaelId, 'Flagged Duplicate',
    'Possible duplicate listing from GUSALING VILLEGAS (GV) 2nd Floor (check PLM-FND-0142 vs PLM-FND-0139).',
    daysAgo(0, 3), daysAgo(0, 3)
  );

  await insertModFlag.run(
    crypto.randomUUID(), 'CHAT-FLG-019', 'chat', null, convWallet, makiId, "Extortion / Finder's Fee Demand",
    'Reported suspicious finder fee demand on ticket PLM-FND-0138 involving @AnonUser (CBA).',
    daysAgo(0, 5), daysAgo(0, 5)
  );

  await insertNotif.run(
    crypto.randomUUID(), modId, 'moderation', 'New flagged chat transcript CHAT-FLG-019',
    'Reported by @Maki • CISTM for review in Moderator Console.', '/admin', false, daysAgo(0, 5)
  );

  await recordAuditLog({
    actorUserId: modId,
    action: 'initial_seed_completed',
    entityType: 'system',
    entityId: null,
    metadata: { locationsCount: 16 },
  });
}
