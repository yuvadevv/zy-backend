import { ensureCoinSchema } from './coinService.js';

export const FACULTY = 'faculty';

/** Students need year + section; faculty only need name, department, block and an employee / roll id. */
export function isProfileComplete(r) {
  if (!r || !r.academic_profile_completed) return false;
  const base = r.roll_number && r.college_id && r.branch_id && r.block_id;
  if (r.user_type === FACULTY) return Boolean(base);
  return Boolean(base && r.year && r.section);
}

export async function getStudentByUserId(db, userId) {
  try {
    await ensureCoinSchema(db);
    const stmt = db.prepare(`
      SELECT s.id, s.name, s.roll_number, s.phone, s.email, s.avatar_url, s.academic_profile_completed,
             s.college_id, s.branch_id, s.study_year_id as year, s.semester_id as semester, s.section,
             s.block_id, s.user_type, s.coin_balance,
             c.name as college_name, b.name as branch_name,
             ay.label as year_label, sem.label as semester_label, sec.name as section_name,
             bl.name as block_name
      FROM students s
      LEFT JOIN colleges c ON s.college_id = c.id
      LEFT JOIN branches b ON s.branch_id = b.id
      LEFT JOIN academic_years ay ON s.study_year_id = ay.id
      LEFT JOIN semesters sem ON s.semester_id = sem.id
      LEFT JOIN sections sec ON s.section = sec.id
      LEFT JOIN blocks bl ON s.block_id = bl.id
      WHERE s.id = ?
    `).bind(userId);
    
    const result = await stmt.first();
    if (result) {
      result.academic_profile_completed = isProfileComplete(result);
    }
    return result;
  } catch (e) {
    const stmt = db.prepare(`
      SELECT s.id, s.name, s.roll_number, s.phone, s.email,
             s.college_id, s.branch_id, s.study_year_id as year, s.semester_id as semester
      FROM students s
      WHERE s.id = ?
    `).bind(userId);
    
    const result = await stmt.first();
    if (result) {
      result.academic_profile_completed = isProfileComplete(result);
    }
    return result;
  }
}

/**
 * Authoritative Server-side Verification for Academic Profile Completion
 * Blocks orders if profile is incomplete or missing any required delivery fields.
 */
export async function verifyStudentAcademicProfile(db, studentId) {
  if (!studentId) {
    return {
      valid: false,
      error: 'UNAUTHORIZED',
      message: 'Authentication required to place orders.'
    };
  }

  const student = await getStudentByUserId(db, studentId);

  if (!student) {
    return {
      valid: false,
      error: 'PROFILE_COMPLETION_REQUIRED',
      message: 'Please provide your academic details before placing your first order. This helps us deliver your orders to the correct block.',
      missingFields: ['college', 'branch', 'year', 'section', 'block', 'roll_number']
    };
  }

  const missingFields = [];
  if (!student.college_id) missingFields.push('college');
  if (!student.branch_id) missingFields.push('branch');
  if (student.user_type !== FACULTY) {
    if (!student.year) missingFields.push('academic_year');
    if (!student.section) missingFields.push('section');
  }
  if (!student.block_id) missingFields.push('block');
  if (!student.roll_number || !student.roll_number.trim()) missingFields.push('roll_number');

  if (missingFields.length > 0 || !student.academic_profile_completed) {
    return {
      valid: false,
      error: 'PROFILE_COMPLETION_REQUIRED',
      message: 'Please provide your academic details before placing your first order. This helps us deliver your orders to the correct block.',
      missingFields,
      student
    };
  }

  return {
    valid: true,
    student
  };
}

export async function upsertStudent(db, studentData, opts = {}) {
  const { 
    id, 
    roll_number, 
    name, 
    phone, 
    email, 
    avatar_url,
    college_id, 
    branch_id, 
    study_year_id, 
    semester_id, 
    section, 
    block_id,
    user_type
  } = studentData;
  const now = Date.now();
  await ensureCoinSchema(db);
  const userType = user_type === FACULTY ? FACULTY : 'student';

  // Normalize and clean roll number
  const cleanRollNumber = roll_number ? roll_number.trim().toUpperCase() : null;
  let sameOwnerId = null;

  // Uniqueness checks (roll / employee id, mobile). A leftover half-finished row is released; a real owner is named.
  if (cleanRollNumber) {
    const holder = await db.prepare(
      'SELECT id, email, academic_profile_completed FROM students WHERE UPPER(roll_number) = ? AND id != ?'
    ).bind(cleanRollNumber, id).first();
    if (holder) {
      let released = await releaseAbandonedRow(db, holder);
      if (!released && isCollegeEmailOf(opts.authEmail, cleanRollNumber) && !isCollegeEmailOf(holder.email, cleanRollNumber)) {
        // Same person, second login: they first signed in with a personal email, now with their college email (which
        // is their roll number). The college email proves the roll number is theirs, so it moves to this login.
        // The old login is kept (orders and all) but loses the roll number / mobile number.
        released = await moveToCollegeLogin(db, holder);
        sameOwnerId = holder.id;
      }
      if (!released) throw duplicateError('ROLL_NUMBER_DUPLICATE', 'roll number', holder);
    }
  }
  if (phone) {
    const holder = await db.prepare('SELECT id, email, academic_profile_completed FROM students WHERE phone = ? AND id != ?').bind(phone, id).first();
    if (holder) {
      let released = await releaseAbandonedRow(db, holder, true);
      if (!released && sameOwnerId && holder.id === sameOwnerId) released = true; // already moved above
      if (!released) throw duplicateError('PHONE_DUPLICATE', 'mobile number', holder);
    }
  }

  // Resolve block name (e.g. 'A-BLOCK') to blocks.id if needed
  let finalBlockId = block_id || null;
  if (finalBlockId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(finalBlockId)) {
    const blRow = await db.prepare('SELECT id FROM blocks WHERE name = ? OR id = ?').bind(finalBlockId, finalBlockId).first();
    if (blRow) finalBlockId = blRow.id;
  }

  // Resolve section name (e.g. 'A', 'B', 'C') to sections.id if needed
  let finalSectionId = section || null;
  if (finalSectionId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(finalSectionId)) {
    const secRow = await db.prepare('SELECT id FROM sections WHERE name = ? OR id = ?').bind(finalSectionId, finalSectionId).first();
    if (secRow) finalSectionId = secRow.id;
  }

  // Compute profile completion status
  const isComplete = Boolean(
    cleanRollNumber &&
    college_id &&
    branch_id &&
    finalBlockId &&
    (userType === FACULTY || (study_year_id && finalSectionId))
  ) ? 1 : 0;

  const stmt = db.prepare(`
    INSERT INTO students (
      id, roll_number, name, phone, email, avatar_url,
      college_id, branch_id, study_year_id, semester_id,
      section, block_id, academic_profile_completed, user_type,
      account_status, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      roll_number = excluded.roll_number,
      name = excluded.name,
      phone = excluded.phone,
      email = excluded.email,
      avatar_url = COALESCE(excluded.avatar_url, students.avatar_url),
      college_id = excluded.college_id,
      branch_id = excluded.branch_id,
      study_year_id = excluded.study_year_id,
      semester_id = excluded.semester_id,
      section = excluded.section,
      block_id = excluded.block_id,
      academic_profile_completed = excluded.academic_profile_completed,
      user_type = excluded.user_type,
      updated_at = excluded.updated_at
    RETURNING id, name, roll_number, phone, email, avatar_url, college_id, branch_id,
              study_year_id as year, semester_id as semester, section, block_id,
              academic_profile_completed, user_type
  `).bind(
    id, 
    cleanRollNumber, 
    name, 
    phone, 
    email || null, 
    avatar_url || null,
    college_id, 
    branch_id, 
    study_year_id, 
    semester_id || 's_1', 
    finalSectionId || null, 
    finalBlockId || null, 
    isComplete, 
    userType,
    now, 
    now
  );

  const result = await stmt.first();
  if (result) {
    result.academic_profile_completed = Boolean(result.academic_profile_completed);
  }
  return result;
}


function maskEmail(email) {
  if (!email || !String(email).includes('@')) return null;
  const [u, d] = String(email).split('@');
  return `${u.slice(0, 2)}${'*'.repeat(Math.max(1, Math.min(4, u.length - 2)))}@${d}`;
}

function duplicateError(code, what, holder) {
  const hint = maskEmail(holder?.email);
  const err = new Error(`This ${what} is already registered with another account${hint ? ` (${hint})` : ''}. Sign in with that account, or contact support if it is not yours.`);
  err.code = code;
  err.holder_hint = hint;
  return err;
}

/**
 * A row that never finished its profile and has no orders blocks nobody: free its roll number / mobile so the
 * real owner can use them. Returns false (nothing freed) when the row is a genuine, used account.
 */
const PUBLIC_MAIL = /@(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|proton|protonmail|rediffmail|aol|zoho)\./i;
/** True when the email is a college address (not a public mail provider) whose name part is exactly this roll number. */
export function isCollegeEmailOf(email, roll) {
  const e = String(email || '').trim().toLowerCase();
  const r = String(roll || '').trim().toLowerCase();
  if (!e || !r || PUBLIC_MAIL.test(e)) return false;
  return e.split('@')[0] === r;
}

/** Frees the roll number and mobile of an older login of the same person (the row and its orders stay). */
async function moveToCollegeLogin(db, holder) {
  const tag = String(holder.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
  await db.prepare('UPDATE students SET roll_number = ?, phone = ?, updated_at = ? WHERE id = ?')
    .bind(`MOVED-${tag}`, `M${tag}`.slice(0, 13), Date.now(), holder.id).run();
  return true;
}

async function releaseAbandonedRow(db, holder, phoneOnly = false) {
  if (!holder || holder.academic_profile_completed) return false;
  const used = await db.prepare(`
    SELECT (SELECT COUNT(*) FROM food_orders WHERE student_id = ?1) + (SELECT COUNT(*) FROM orders WHERE student_id = ?1) AS n
  `).bind(holder.id).first().catch(() => ({ n: 1 }));
  if (Number(used?.n) > 0) return false;
  const tag = String(holder.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
  await db.prepare('UPDATE students SET roll_number = ?, phone = ?, updated_at = ? WHERE id = ?')
    .bind(`RELEASED-${tag}`, `R${tag}`.slice(0, 13), Date.now(), holder.id).run();
  return true;
}

// Every table that stores a student id. Used when the SAME person (same verified email) signs in with a new login id.
const STUDENT_ID_COLUMNS = [
  ['orders', 'student_id'], ['refunds', 'student_id'], ['oversized_file_requests', 'student_id'], ['documents', 'student_id'],
  ['notifications', 'student_id'], ['notification_recipients', 'user_id'], ['student_referral_codes', 'student_id'],
  ['referrals', 'referrer_id'], ['referrals', 'referred_id'], ['ambassador_notification_subscribers', 'student_id'],
  ['food_orders', 'student_id'], ['food_checkouts', 'student_id'], ['food_order_issues', 'student_id'],
  ['push_subscriptions', 'student_id'], ['push_delivery_logs', 'student_id'], ['food_upi_payments', 'student_id'],
  ['food_order_ratings', 'student_id'], ['coin_ledger', 'student_id']
];

/**
 * Same person, new login id (for example Google sign-in after an email sign-up): move the existing profile, orders,
 * coins and referrals over to the new id instead of asking for the roll number again and rejecting it as "taken".
 * Only runs when the verified email on the new login equals the email stored on the old profile.
 */
export async function relinkStudentByEmail(db, newId, email) {
  const mail = String(email || '').trim().toLowerCase();
  if (!newId || !mail) return null;
  const mine = await db.prepare('SELECT id FROM students WHERE id = ?').bind(newId).first();
  const old = await db.prepare('SELECT id, academic_profile_completed FROM students WHERE LOWER(email) = ? AND id != ?').bind(mail, newId).first();
  if (!old) return null;
  if (mine) {
    // The new id already has an (empty) stub row from sign-in. Drop it, the old profile wins.
    const stubUse = await db.prepare(`SELECT (SELECT COUNT(*) FROM food_orders WHERE student_id = ?1) + (SELECT COUNT(*) FROM orders WHERE student_id = ?1) AS n`).bind(newId).first().catch(() => ({ n: 1 }));
    if (Number(stubUse?.n) > 0) return null;
  }
  // Only touch tables that exist on this database
  const existing = new Set(((await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).results || []).map((r) => r.name));
  const stmts = [db.prepare('PRAGMA defer_foreign_keys = ON')];
  if (mine) stmts.push(db.prepare('DELETE FROM students WHERE id = ?').bind(newId));
  for (const [table, col] of STUDENT_ID_COLUMNS) {
    if (existing.has(table)) stmts.push(db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`).bind(newId, old.id));
  }
  stmts.push(db.prepare('UPDATE students SET id = ?, updated_at = ? WHERE id = ?').bind(newId, Date.now(), old.id));
  await db.batch(stmts);
  return { from: old.id, to: newId };
}
