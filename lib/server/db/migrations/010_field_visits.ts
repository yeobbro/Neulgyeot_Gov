/**
 * Field mobile (docs/FIELD_MOBILE.md):
 *  - service_visits: check-in note, missed reason (required when missed), who changed it
 *  - field_dispatches: link to the case record written from the field note on completion
 */
export const version = "010_field_visits";

export const up = `
ALTER TABLE service_visits
  ADD COLUMN note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  ADD COLUMN missed_reason text CHECK (missed_reason IS NULL OR char_length(missed_reason) BETWEEN 2 AND 300),
  ADD COLUMN updated_by text,
  ADD COLUMN updated_at timestamptz;
ALTER TABLE service_visits ADD CONSTRAINT service_visits_missed_needs_reason CHECK (status <> 'missed' OR missed_reason IS NOT NULL);
ALTER TABLE field_dispatches ADD COLUMN case_record_id text;
`;

export const down = `
ALTER TABLE field_dispatches DROP COLUMN IF EXISTS case_record_id;
ALTER TABLE service_visits DROP CONSTRAINT IF EXISTS service_visits_missed_needs_reason;
ALTER TABLE service_visits DROP COLUMN IF EXISTS updated_at, DROP COLUMN IF EXISTS updated_by, DROP COLUMN IF EXISTS missed_reason, DROP COLUMN IF EXISTS note;
`;
