import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  db,
  getNextCodeSequence,
  initSchema,
  isUniqueConstraintError,
  isUniqueViolationOn,
  withSavepoint,
  withTransaction,
} from './db.ts';
import { ITEM_CATEGORIES, PLM_BUILDINGS } from '../src/shared/domain.ts';
import { generateTicketId, ticketIdPrefix } from '../src/shared/masking.ts';

/**
 * Regression tests for the unique-code retry loops. On PostgreSQL, a unique violation aborts the
 * surrounding transaction, so retries MUST run inside a savepoint. These tests run against whichever
 * database the environment configures (local SQLite by default, PostgreSQL when SUPABASE_* is set).
 */

async function insertTestProfile(): Promise<string> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO profiles (id, full_name, nickname, email, college, avatar_url, password_hash, role, is_verified, is_suspended, created_at, updated_at)
       VALUES (?, 'Sequence Tester', 'seqtest', ?, 'CISTM', '/assets/images/avatar-maki.jpg', 'x', 'student', true, false, ?, ?)`
    )
    .run(id, `seq-${id.slice(0, 8)}@plm.edu.ph`, now, now);
  return id;
}

async function insertItem(userId: string, ticketId: string): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO items (id, ticket_id, user_id, type, status, title, category, building, landmark, event_at, description, auto_archives_at, created_at, updated_at)
       VALUES (?, ?, ?, 'found', 'unclaimed', 'Sequence test item', ?, ?, 'Test landmark', ?, 'Sequence test description', ?, ?, ?)`
    )
    .run(crypto.randomUUID(), ticketId, userId, ITEM_CATEGORIES[0], PLM_BUILDINGS[0].id, now, now, now, now);
}

test('withSavepoint lets a transaction continue after a unique violation, and retries succeed', async () => {
  await initSchema();
  const userId = await insertTestProfile();
  const seq = await getNextCodeSequence('items', ticketIdPrefix('found'), 142);
  const takenTicket = generateTicketId('found', seq);
  await insertItem(userId, takenTicket);

  let usedTicket = '';
  await withTransaction(async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = generateTicketId('found', seq + attempt);
      try {
        await withSavepoint(() => insertItem(userId, candidate));
        usedTicket = candidate;
        break;
      } catch (err) {
        assert.ok(isUniqueConstraintError(err));
        assert.ok(isUniqueViolationOn(err, 'ticket_id'));
        assert.equal(isUniqueViolationOn(err, 'claim_code'), false);
      }
    }
  });

  assert.equal(usedTicket, generateTicketId('found', seq + 1));
  const committed = await db
    .prepare('SELECT COUNT(*) AS cnt FROM items WHERE ticket_id IN (?, ?)')
    .get<{ cnt: number | string }>(takenTicket, usedTicket);
  assert.equal(Number(committed?.cnt), 2);

  // Next sequence is based on the highest code, not row counts.
  const next = await getNextCodeSequence('items', ticketIdPrefix('found'), 142);
  assert.equal(next, seq + 2);

  await db.prepare('DELETE FROM profiles WHERE id = ?').run(userId);
});

test('getNextCodeSequence respects the floor when no codes exist for a prefix', async () => {
  await initSchema();
  const next = await getNextCodeSequence('claims', 'CLM-1999-', 90);
  assert.equal(next, 91);
});
