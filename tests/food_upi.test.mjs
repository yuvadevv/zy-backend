import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  submitFoodUtrPayment,
  listFoodUtrPayments,
  reviewFoodUtrPayment
} from '../backend/worker/src/services/foodUpiService.js';

function createD1Adapter(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      let args = [];
      return {
        bind(...params) {
          args = params;
          return this;
        },
        async first() {
          return stmt.get(...args) ?? null;
        },
        async all() {
          return { results: stmt.all(...args) };
        },
        async run() {
          const info = stmt.run(...args);
          return { meta: { changes: Number(info.changes ?? 0) } };
        }
      };
    }
  };
}

test('food UPI UTR: submission, duplicate UTR block, admin approve/reject & idempotency', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE food_orders (
      id TEXT PRIMARY KEY,
      student_id TEXT NOT NULL,
      grand_total INTEGER NOT NULL,
      payment_status TEXT NOT NULL,
      order_status TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  const sqlUtr = fs.readFileSync(new URL('../database/migrations/0019_kreya_food_upi_utr.sql', import.meta.url), 'utf8');
  sqlite.exec(sqlUtr);
  const now = Date.now();
  sqlite.prepare("INSERT INTO food_orders (id, student_id, grand_total, payment_status, order_status, updated_at) VALUES ('fo_1', 'stu1', 150, 'pending', 'placed', ?)").run(now);
  sqlite.prepare("INSERT INTO food_orders (id, student_id, grand_total, payment_status, order_status, updated_at) VALUES ('fo_2', 'stu2', 200, 'pending', 'placed', ?)").run(now);
  const db = createD1Adapter(sqlite);

  const p1 = await submitFoodUtrPayment(db, { studentId: 'stu1', orderId: 'fo_1', utr: 'FOODUTR12345' });
  assert.equal(p1.status, 'PENDING_VERIFICATION');
  assert.equal(p1.amount_inr, 150);

  // Duplicate UTR rejected
  await assert.rejects(
    () => submitFoodUtrPayment(db, { studentId: 'stu2', orderId: 'fo_2', utr: 'FOODUTR12345' }),
    /Duplicate UTR/i
  );

  // Admin approve & idempotency
  assert.equal((await listFoodUtrPayments(db)).length, 1);
  const r1 = await reviewFoodUtrPayment(db, { paymentId: p1.id, decision: 'APPROVE', adminId: 'adm1' });
  assert.equal(r1.payment.status, 'APPROVED');
  assert.equal(r1.idempotent, false);
  const r2 = await reviewFoodUtrPayment(db, { paymentId: p1.id, decision: 'APPROVE', adminId: 'adm1' });
  assert.equal(r2.idempotent, true);
  assert.equal((await db.prepare("SELECT payment_status FROM food_orders WHERE id = 'fo_1'").first()).payment_status, 'paid');

  // Admin reject
  const p2 = await submitFoodUtrPayment(db, { studentId: 'stu2', orderId: 'fo_2', utr: 'FOODUTR99999' });
  const rej = await reviewFoodUtrPayment(db, { paymentId: p2.id, decision: 'REJECT', reason: 'Mismatch', adminId: 'adm1' });
  assert.equal(rej.payment.status, 'REJECTED');
  const fo2 = await db.prepare("SELECT payment_status, order_status FROM food_orders WHERE id = 'fo_2'").first();
  assert.equal(fo2.payment_status, 'failed');
  assert.equal(fo2.order_status, 'cancelled');
});
