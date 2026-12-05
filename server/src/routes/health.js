import { Router } from 'express';
import { query, one } from '../db.js';
import { requireRole } from '../middleware/auth.js';
import { notFound, toInt, badRequest } from '../utils/http.js';
import { audit } from '../utils/audit.js';
import { assertCanViewMember } from '../utils/domain.js';
import { ENCRYPTED_BOOL_FIELDS, encryptField, decryptForViewer } from '../utils/healthCrypto.js';

const router = Router();

const BOOL_FIELDS = [
  'has_heart_condition', 'has_chest_pain', 'has_dizziness', 'has_bone_joint_problem',
  'takes_medication', 'is_pregnant', 'smoker', 'consent',
];
const TEXT_FIELDS = [
  'medications', 'medical_conditions', 'injuries', 'activity_level', 'fitness_goals',
  'emergency_contact_name', 'emergency_contact_phone',
];
const ALL = [...BOOL_FIELDS, ...TEXT_FIELDS];

// v2 SEC-11: the activity_level CHECK was dropped from the database (it needed the
// plaintext) and now lives here.
const ACTIVITY_LEVELS = ['sedentary', 'light', 'moderate', 'active', 'very_active'];

// v2 SEC-11: every health field is encrypted (AES-256-GCM) before it reaches the
// database. The yes/no answers are encrypted as "true"/"false" and cast back to
// booleans on read. consent is the only field left in the clear (a consent flag,
// not health data).
function values(body, memberId) {
  const activity = body?.activity_level;
  if (activity && !ACTIVITY_LEVELS.includes(activity)) throw badRequest('Please choose a valid activity level');
  return ALL.map((f) => {
    if (f === 'consent') return Boolean(body?.consent);
    if (ENCRYPTED_BOOL_FIELDS.includes(f)) return encryptField(body?.[f] ? '1' : '0', memberId, f);
    const raw = f === 'activity_level' ? (activity || 'moderate') : (body?.[f] || null);
    return encryptField(raw, memberId, f);
  });
}

router.get('/mine', requireRole('member'), async (req, res) => {
  const row = await one('select * from gym_v2.health_questionnaires where member_id = $1', [req.user.id]);
  res.json(await decryptForViewer(req, row)); // SEC-11: the member's own questionnaire
});

async function upsert(req, res) {
  if (!req.body?.consent) throw badRequest('Please confirm the declaration before saving');
  const cols = ALL.join(', ');
  const placeholders = ALL.map((_, i) => `$${i + 2}`).join(', ');
  const updates = ALL.map((f) => `${f} = excluded.${f}`).join(', ');
  const existing = await one('select id from gym_v2.health_questionnaires where member_id = $1', [req.user.id]);
  const row = await one(
    `insert into gym_v2.health_questionnaires (member_id, ${cols}) values ($1, ${placeholders})
     on conflict (member_id) do update set ${updates} returning *`,
    [req.user.id, ...values(req.body, req.user.id)],
  );
  await audit(req, existing ? 'health_questionnaire.update' : 'health_questionnaire.create', 'health_questionnaire', row.id);
  res.status(existing ? 200 : 201).json(await decryptForViewer(req, row));
}

router.post('/mine', requireRole('member'), upsert);
router.put('/mine', requireRole('member'), upsert);

router.delete('/mine', requireRole('member'), async (req, res) => {
  const row = await one('delete from gym_v2.health_questionnaires where member_id = $1 returning id', [req.user.id]);
  if (!row) throw notFound('You have not filled in a questionnaire');
  await audit(req, 'health_questionnaire.delete', 'health_questionnaire', row.id);
  res.json({ ok: true });
});

// Trainer (assigned) or admin views a member's questionnaire
router.get('/member/:memberId', requireRole('trainer', 'admin'), async (req, res) => {
  const memberId = toInt(req.params.memberId);
  await assertCanViewMember(req.user, memberId); // existing check: assigned trainer or admin
  const row = await one('select * from gym_v2.health_questionnaires where member_id = $1', [memberId]);
  res.json(await decryptForViewer(req, row)); // SEC-11: decrypted only after the check passed
});

// Admin list of all questionnaires
router.get('/', requireRole('admin'), async (req, res) => {
  const { rows } = await query(
    `select h.*, u.full_name as member_name from gym_v2.health_questionnaires h
       join gym_v2.users u on u.id = h.member_id order by h.updated_at desc`,
  );
  // SEC-11: admin only (requireRole above); one damaged row doesn't hide the rest
  res.json(await Promise.all(rows.map((r) => decryptForViewer(req, r, { strict: false }))));
});

export default router;
