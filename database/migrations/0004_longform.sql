-- Long-form content quality metadata (additive only).
-- content_format: deep_educational | tutorial | thought_leadership |
-- announcement | engagement_question | promotional.
ALTER TABLE content_items ADD COLUMN content_format TEXT NOT NULL DEFAULT '';
ALTER TABLE content_items ADD COLUMN target_word_min INTEGER;
ALTER TABLE content_items ADD COLUMN target_word_max INTEGER;
ALTER TABLE content_items ADD COLUMN word_count INTEGER;
ALTER TABLE content_items ADD COLUMN quality_score INTEGER;

ALTER TABLE content_plan_slots ADD COLUMN content_format TEXT NOT NULL DEFAULT '';
ALTER TABLE content_plan_slots ADD COLUMN target_word_min INTEGER;
ALTER TABLE content_plan_slots ADD COLUMN target_word_max INTEGER;
ALTER TABLE content_plan_slots ADD COLUMN word_count INTEGER;
ALTER TABLE content_plan_slots ADD COLUMN quality_score INTEGER;
