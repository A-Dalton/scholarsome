const {
  dateChrono,
  defineScheduler,
  Rating
} = require("ts-fsrs");
const {
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerStatsMiddleware
} = require("ts-fsrs/middlewares");
const { FSRS7Model, FSRS7_DEFAULT_WEIGHTS } = require("ts-fsrs/models/fsrs-7");

const definition = defineScheduler({
  model: FSRS7Model,
  chrono: dateChrono
}).use(
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerStatsMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware
);

function make(retention = 0.9) {
  return definition.create({
    config: {
      weights: [...FSRS7_DEFAULT_WEIGHTS],
      fractionalDays: true,
      enableShortTerm: true,
      desiredRetention: retention,
      learningSteps: ["23h", "1d"],
      relearningSteps: ["23h"],
      graduatingInterval: 1,
      allowModelOverride: false,
      enableFuzz: false,
      maximumInterval: 36500,
      clearStatsOnForget: false
    }
  });
}

function gradeLabel(rating) {
  if (rating === Rating.Again) return "Again";
  if (rating === Rating.Hard) return "Hard";
  if (rating === Rating.Good) return "Good";
  return "Easy";
}

function sim(history, retention = 0.9) {
  const scheduler = make(retention);
  let card = scheduler.newCard({ now: new Date("2026-10-01T00:00:00Z"), cardId: "sim-card" });
  let t = new Date("2026-10-01T00:00:00Z");

  history.forEach((rating, i) => {
    if (i > 0) t = new Date(card.dueAt.getTime());

    const result = scheduler.review({ card, now: t, grade: rating });
    card = result.card;

    console.log(
      i + 1,
      gradeLabel(rating),
      "state", card.state,
      "steps", card.learningStep,
      "review", result.revlog.reviewTime.toISOString(),
      "due", card.dueAt.toISOString(),
      "schedDays", card.scheduledDays.toFixed(4),
      "stab", card.stability.toFixed(3),
      "fast", card.stabilityFast.toFixed(3),
      "diffDays", ((card.dueAt - t) / 86400000).toFixed(4)
    );
  });
}

console.log("=== 2 Good + 1 Hard ===");
sim([3, 3, 2]);
console.log("=== 3 Good ===");
sim([3, 3, 3]);
console.log("=== 3 Good + 1 Hard ===");
sim([3, 3, 3, 2]);
console.log("=== 3 Good + 1 Easy ===");
sim([3, 3, 3, 4]);
console.log("=== 6 Good ===");
sim([3, 3, 3, 3, 3, 3]);
