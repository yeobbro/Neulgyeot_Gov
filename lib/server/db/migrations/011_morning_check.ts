/**
 * AI draft kind `morning_check` (아침 안부 요약, docs/MORNING_CHECK_AI.md). Case target only, like the other case kinds.
 * The kind list is written out here (not imported) so this migration stays fixed when the list changes later.
 */
export const version = "011_morning_check";

export const up = `
ALTER TABLE ai_drafts DROP CONSTRAINT IF EXISTS ai_drafts_kind_check;
ALTER TABLE ai_drafts ADD CONSTRAINT ai_drafts_kind_check CHECK (kind IN ('referral_summary', 'social_opinion', 'meeting_brief', 'morning_check'));
`;

// Down keeps nothing of the new kind: morning-check drafts are discarded summaries that can be regenerated.
export const down = `
UPDATE ai_drafts SET source_job_id = NULL WHERE kind = 'morning_check';
DELETE FROM ai_jobs WHERE draft_id IN (SELECT id FROM ai_drafts WHERE kind = 'morning_check') OR result_draft_id IN (SELECT id FROM ai_drafts WHERE kind = 'morning_check');
DELETE FROM ai_source_references WHERE draft_id IN (SELECT id FROM ai_drafts WHERE kind = 'morning_check');
DELETE FROM ai_drafts WHERE kind = 'morning_check';
ALTER TABLE ai_drafts DROP CONSTRAINT IF EXISTS ai_drafts_kind_check;
ALTER TABLE ai_drafts ADD CONSTRAINT ai_drafts_kind_check CHECK (kind IN ('referral_summary', 'social_opinion', 'meeting_brief'));
`;
