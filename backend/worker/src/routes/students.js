import { getStudentByUserId, upsertStudent, relinkStudentByEmail, FACULTY } from '../services/studentService.js';
import { successResponse, errorResponse } from '../utils/response.js';

export async function handleGetMe(request, env, context) {
  const userId = context.user.id;
  
  try {
    let student = await getStudentByUserId(env.DB, userId);

    // Same person signing in with a different login method (same verified email): reuse the profile they already have.
    if (!student && context.user?.email) {
      try {
        const moved = context.user.emailVerified ? await relinkStudentByEmail(env.DB, userId, context.user.email) : null;
        if (moved) student = await getStudentByUserId(env.DB, userId);
      } catch (linkErr) {
        console.warn('Account relink skipped:', linkErr?.message);
      }
    }
    
    if (!student) {
      // For new Google users who haven't completed their academic profile yet
      const userName = context.user?.user_metadata?.full_name || 
                       context.user?.user_metadata?.name || 
                       context.user?.name || 
                       (context.user?.email ? context.user.email.split('@')[0] : 'Student');
      const userAvatar = context.user?.user_metadata?.avatar_url || 
                         context.user?.user_metadata?.picture || 
                         null;
      const userPhone = context.user?.user_metadata?.phone || 
                        context.user?.phone || 
                        '';

      return successResponse({ 
        student: {
          id: userId,
          name: userName,
          email: context.user?.email || '',
          phone: userPhone,
          avatar_url: userAvatar,
          academic_profile_completed: false
        }
      }, 200);
    }
    
    // If avatar_url is not set in DB but available from current session, attach it
    if (!student.avatar_url && (context.user?.user_metadata?.avatar_url || context.user?.user_metadata?.picture)) {
      student.avatar_url = context.user.user_metadata.avatar_url || context.user.user_metadata.picture;
    }

    // Automatically ensure student has a referral code backfilled
    try {
      const { getOrCreateReferralCode } = await import('../services/referralService.js');
      const referralCode = await getOrCreateReferralCode(env.DB, userId);
      student.referral_code = referralCode;
    } catch (refErr) {
      console.warn('Student referral code backfill non-fatal:', refErr);
    }
    
    return successResponse({ student }, 200);
  } catch (error) {
    console.error('D1 error:', error);
    return errorResponse('SERVER_ERROR', 'Failed to retrieve student profile', 500);
  }
}

export async function handlePutMe(request, env, context) {
  const userId = context.user.id;
  
  try {
    const body = await request.json();
    
    // Fetch existing student to support partial updates
    let existing = await getStudentByUserId(env.DB, userId);
    if (!existing && context.user?.email) {
      try {
        if (context.user.emailVerified && await relinkStudentByEmail(env.DB, userId, context.user.email)) existing = await getStudentByUserId(env.DB, userId);
      } catch (linkErr) { console.warn('Account relink skipped:', linkErr?.message); }
    }
    const wasIncomplete = !existing || !existing.academic_profile_completed;
    const userType = body.user_type !== undefined
      ? (body.user_type === FACULTY ? FACULTY : 'student')
      : (existing?.user_type === FACULTY ? FACULTY : 'student');
    const isFaculty = userType === FACULTY;
    
    const parseOptional = (val, existingVal) => {
      const v = val !== undefined ? val : existingVal;
      return v === "" ? null : (v || null);
    };

    const studentName = body.name !== undefined 
      ? body.name 
      : (existing?.name || context.user?.user_metadata?.full_name || context.user?.name || 'Student');

    const studentPhone = body.phone !== undefined 
      ? body.phone 
      : (existing?.phone || context.user?.user_metadata?.phone || '');

    const studentAvatar = body.avatar_url !== undefined
      ? body.avatar_url
      : (existing?.avatar_url || context.user?.user_metadata?.avatar_url || context.user?.user_metadata?.picture || null);

    const studentData = {
      id: userId,
      name: studentName,
      roll_number: body.roll_number !== undefined ? body.roll_number : existing?.roll_number,
      phone: studentPhone,
      email: body.email !== undefined ? body.email : (existing?.email || context.user?.email || null),
      avatar_url: studentAvatar,
      college_id: body.college_id !== undefined ? body.college_id : (existing?.college_id || 'COL-001'),
      branch_id: body.branch_id !== undefined ? body.branch_id : existing?.branch_id,
      study_year_id: isFaculty ? 'faculty' : (body.study_year_id !== undefined ? body.study_year_id : existing?.year),
      semester_id: isFaculty ? 'faculty' : (body.semester_id !== undefined ? body.semester_id : (existing?.semester || 's_1')),
      section: isFaculty ? null : parseOptional(body.section, existing?.section),
      block_id: parseOptional(body.block_id, existing?.block_id),
      user_type: userType
    };
    
    // Format checks on anything the student just typed
    if (body.name !== undefined) {
      studentData.name = String(body.name).replace(/\s+/g, ' ').trim();
      if (studentData.name.length < 2 || studentData.name.length > 80) return errorResponse('BAD_REQUEST', 'Full name must be 2 to 80 characters', 400);
    }
    if (body.phone !== undefined) {
      const digits = String(body.phone).replace(/\D/g, '').slice(-10);
      if (!/^[6-9]\d{9}$/.test(digits)) return errorResponse('BAD_REQUEST', 'Enter a valid 10-digit mobile number', 400);
      studentData.phone = digits;
    }
    if (body.roll_number !== undefined) {
      studentData.roll_number = String(body.roll_number).trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9\-_/.]{4,19}$/.test(studentData.roll_number)) return errorResponse('BAD_REQUEST', 'Roll number must be 5 to 20 letters or numbers', 400);
    }
    if (body.section !== undefined && body.section !== '' && !/^[A-Za-z0-9]{1,3}$/.test(String(body.section).trim())) {
      return errorResponse('BAD_REQUEST', 'Invalid section', 400);
    }

    // Validate required fields for academic profile completion
    const requiredFields = [
      { key: 'name', label: 'Full Name' },
      { key: 'roll_number', label: isFaculty ? 'Employee / ID number' : 'Roll Number' },
      { key: 'phone', label: 'Mobile Number' },
      { key: 'college_id', label: 'College' },
      { key: 'branch_id', label: 'Branch / Department' },
      { key: 'study_year_id', label: 'Academic Year' },
      { key: 'section', label: 'Section' },
      { key: 'block_id', label: 'Block' }
    ];

    for (const field of requiredFields) {
      if (isFaculty && ['study_year_id', 'section'].includes(field.key)) continue;
      if (!studentData[field.key] || !String(studentData[field.key]).trim()) {
        return errorResponse('BAD_REQUEST', `Missing required field: ${field.label}`, 400);
      }
    }
    
    const student = await upsertStudent(env.DB, studentData, { authEmail: context.user?.email });

    // Referral code typed / carried over from the invite link: applied once, while the profile is first completed.
    let referral = null;
    const refCode = body.referral_code ? String(body.referral_code).trim().toUpperCase() : '';
    if (refCode && wasIncomplete) {
      try {
        const { attributeReferral } = await import('../services/referralService.js');
        await attributeReferral(env.DB, userId, refCode);
        referral = { status: 'applied', code: refCode };
      } catch (refErr) {
        referral = { status: 'rejected', code: refCode, reason: refErr?.code || 'ERROR', message: refErr?.message || 'Referral code could not be applied.' };
      }
    }
    return successResponse({ student, referral }, 200);
    
  } catch (error) {
    console.error('D1 Upsert error full message:', error.message || error);
    if (error.code === 'ROLL_NUMBER_DUPLICATE' || error.code === 'PHONE_DUPLICATE') {
      return errorResponse('CONFLICT', error.message, 409);
    }
    if (error.message && (error.message.includes('FOREIGN KEY constraint failed') || error.message.includes('D1_ERROR'))) {
      return errorResponse('BAD_REQUEST', 'Invalid academic relationship or duplicate entry provided.', 400);
    }
    return errorResponse('SERVER_ERROR', error.message || 'Failed to synchronize student profile', 500);
  }
}
