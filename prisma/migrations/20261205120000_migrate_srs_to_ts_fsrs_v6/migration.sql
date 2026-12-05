-- Migrate CardSrsState and CardSrsReviewLog from the v5 ts-fsrs field layout
-- to the v6 scheduler field layout, keeping FSRS-6 weights and memory states.

-- CardSrsState: rename v5 fields, record scheduleStatus, remove elapsedDays.
ALTER TABLE `CardSrsState`
  CHANGE COLUMN `due` `dueAt` DATETIME(3) NOT NULL,
  CHANGE COLUMN `lastReview` `lastReviewAt` DATETIME(3) NULL,
  CHANGE COLUMN `learningSteps` `learningStep` INT NOT NULL,
  ADD COLUMN `scheduleStatus` VARCHAR(191) NOT NULL DEFAULT 'new',
  DROP COLUMN `elapsedDays`;

-- A v6 New card has no previous review time. Review cards reset their step
-- index to 0 when they enter Review.
UPDATE `CardSrsState`
SET `lastReviewAt` = NULL
WHERE `state` = 0;

UPDATE `CardSrsState`
SET `learningStep` = 0
WHERE `state` IN (0, 2);

UPDATE `CardSrsState`
SET `scheduleStatus` = CASE
  WHEN `state` = 0 THEN 'new'
  WHEN `state` = 1 OR `state` = 3 THEN 'learning'
  WHEN `state` = 2 THEN 'review'
  ELSE 'review'
END;

-- CardSrsReviewLog: rename the actual review timestamp and learning-step field,
-- add the v6 pre-review timestamp fields, record scheduleStatus, and remove
-- the v5 elapsed-day fields.
ALTER TABLE `CardSrsReviewLog`
  CHANGE COLUMN `review` `reviewTime` DATETIME(3) NOT NULL,
  CHANGE COLUMN `learningSteps` `learningStep` INT NOT NULL,
  ADD COLUMN `scheduleStatus` VARCHAR(191) NOT NULL DEFAULT 'review',
  ADD COLUMN `dueAt` DATETIME(3) NULL,
  ADD COLUMN `lastReviewAt` DATETIME(3) NULL;

-- Historical v5 `due` held either the previous review time for learned cards
-- or the original due date for the first New-card review. It is not a complete
-- pre-review snapshot, so learned-card legacy rows do not get a fabricated
-- `dueAt`; they are kept as read-only legacy history.
UPDATE `CardSrsReviewLog`
SET `lastReviewAt` = CASE WHEN `state` = 0 THEN NULL ELSE `due` END,
    `dueAt` = CASE WHEN `state` = 0 THEN `due` ELSE NULL END;

UPDATE `CardSrsReviewLog`
SET `scheduleStatus` = CASE
  WHEN `state` = 0 THEN 'new'
  WHEN `state` = 1 OR `state` = 3 THEN 'learning'
  WHEN `state` = 2 THEN 'review'
  ELSE 'review'
END;

ALTER TABLE `CardSrsReviewLog`
  DROP COLUMN `due`,
  DROP COLUMN `elapsedDays`,
  DROP COLUMN `lastElapsedDays`;
