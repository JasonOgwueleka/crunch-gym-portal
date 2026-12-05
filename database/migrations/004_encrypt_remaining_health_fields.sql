-- v2 SEC-11: encrypt the remaining health fields.
--
-- In v1 only the five free-text fields were encrypted. The yes/no health answers,
-- activity_level and fitness_goals were stored in plaintext, so a database leak
-- still exposed medical information. To hold AES-256-GCM ciphertext (enc:v1:...),
-- the boolean answers and activity_level must become text columns. The
-- activity_level CHECK is dropped here and that validation now lives in the server
-- (server/src/routes/health.js). fitness_goals and the five original text fields
-- are already text. consent stays boolean: it records agreement to the
-- declaration, not health information.
--
-- Idempotent: the migration runner re-applies every file, and each action below
-- is safe to run more than once.
alter table gym_v2.health_questionnaires
  drop constraint if exists health_questionnaires_activity_level_check,
  alter column has_heart_condition    drop default,
  alter column has_heart_condition    type text using has_heart_condition::text,
  alter column has_chest_pain         drop default,
  alter column has_chest_pain         type text using has_chest_pain::text,
  alter column has_dizziness          drop default,
  alter column has_dizziness          type text using has_dizziness::text,
  alter column has_bone_joint_problem drop default,
  alter column has_bone_joint_problem type text using has_bone_joint_problem::text,
  alter column takes_medication       drop default,
  alter column takes_medication       type text using takes_medication::text,
  alter column is_pregnant            drop default,
  alter column is_pregnant            type text using is_pregnant::text,
  alter column smoker                 drop default,
  alter column smoker                 type text using smoker::text,
  alter column activity_level         drop default,
  alter column activity_level         drop not null,
  alter column activity_level         type text using activity_level::text;
