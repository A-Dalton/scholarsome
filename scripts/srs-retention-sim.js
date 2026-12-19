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
  if (rating === Rating.Again) return "Don't know";
  if (rating === Rating.Hard) return "Took a while";
  if (rating === Rating.Good) return "Had to think";
  return "Knew instantly";
}

function sim(history, retention) {
  const scheduler = make(retention);
  let card = scheduler.newCard({ now: new Date("2026-10-01T00:00:00Z"), cardId: "sim-card" });
  let t = new Date("2026-10-01T00:00:00Z");
  const out = [];

  history.forEach((rating, i) => {
    if (i > 0) t = new Date(card.dueAt.getTime());

    const result = scheduler.review({ card, now: t, grade: rating });
    card = result.card;
    out.push({
      i: i + 1,
      rating,
      state: card.state,
      steps: card.learningStep,
      dueDays: (card.dueAt - t) / 86400000,
      stab: card.stability,
      fast: card.stabilityFast
    });
  });

  console.log("retention", retention);
  out.forEach((o) => {
    console.log(
      o.i,
      gradeLabel(o.rating),
      o.state,
      o.steps,
      "dueDays", o.dueDays.toFixed(4),
      "stab", o.stab.toFixed(2),
      "fast", o.fast.toFixed(2)
    );
  });
  console.log();
}

for (const r of [0.9, 0.95, 0.97, 0.98]) {
  sim([3, 3, 2], r);
  sim([3, 3, 3, 4, 3, 3], r);
}
