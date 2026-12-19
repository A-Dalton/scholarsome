-- Add FSRS-7 persistence fields and change fractional scheduling fields to
-- DOUBLE, so fractional same-day intervals are kept instead of truncated.

ALTER TABLE `CardSrsState`
  ADD COLUMN `modelVersion` VARCHAR(191) NOT NULL DEFAULT 'FSRS-6',
  ADD COLUMN `stabilityFast` DOUBLE NULL,
  MODIFY COLUMN `scheduledDays` DOUBLE NOT NULL;

ALTER TABLE `CardSrsReviewLog`
  ADD COLUMN `modelVersion` VARCHAR(191) NOT NULL DEFAULT 'FSRS-6',
  ADD COLUMN `stabilityFast` DOUBLE NULL,
  MODIFY COLUMN `scheduledDays` DOUBLE NOT NULL;
