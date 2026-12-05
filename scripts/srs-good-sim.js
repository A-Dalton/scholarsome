const tsfsrs = require("ts-fsrs");
const {
  ConvertStepUnitToMinutes,
  dateChrono,
  defineMiddleware,
  defineScheduler,
  Rating,
  State
} = tsfsrs;
const {
  learningStepFieldsSchema,
  learningStepsConfigSchema,
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerStatsMiddleware
} = require("ts-fsrs/middlewares");
const { FSRS6Model, FSRS6_DEFAULT_WEIGHTS, migrateFSRS6Parameters } = require("ts-fsrs/models/fsrs-6");

function customLearningSteps(config, state, currentStep) {
  const steps = state === State.Relearning || state === State.Review ? config.relearningSteps : config.learningSteps;
  if (steps.length === 0 || currentStep >= steps.length) return {};

  const firstMinutes = ConvertStepUnitToMinutes(steps[0]);
  const result = {
    [Rating.Again]: { intervalDays: firstMinutes / 1440, nextStep: 0 }
  };

  if (state === State.Review) return result;

  if (steps.length === 1) {
    result[Rating.Hard] = {
      intervalDays: Math.round(firstMinutes * 1.5) / 1440,
      nextStep: 0
    };
    return result;
  }

  const nextStep = currentStep + 1;
  if (nextStep < steps.length) {
    const currentMinutes = ConvertStepUnitToMinutes(steps[currentStep]);
    const nextMinutes = ConvertStepUnitToMinutes(steps[nextStep]);
    result[Rating.Hard] = {
      intervalDays: Math.round((currentMinutes + nextMinutes) / 2) / 1440,
      nextStep
    };
    result[Rating.Good] = {
      intervalDays: nextMinutes / 1440,
      nextStep
    };
  } else {
    result[Rating.Hard] = { intervalDays: 0, nextStep: steps.length };
    result[Rating.Good] = { intervalDays: 0, nextStep: steps.length };
  }

  return result;
}

function nextLearningState(state) {
  if (state === State.New) return State.Learning;
  if (state === State.Review) return State.Relearning;
  return state;
}

const customLearningStepsMiddleware = defineMiddleware({
  name: Symbol("scholarsome-learning-steps"),
  schema: {
    config: learningStepsConfigSchema,
    card: learningStepFieldsSchema,
    revlog: learningStepFieldsSchema
  },
  defaultValue: {
    card() {
      return { learningStep: 0 };
    }
  },
  handlers: {
    nextInterval(ctx, next) {
      if (!ctx.config.enableShortTerm) {
        next();
        return;
      }

      const steps = customLearningSteps(ctx.config, ctx.input.card.state, ctx.input.card.learningStep);
      const candidate = ctx.candidate;
      const modelNextInterval = candidate.nextInterval;
      candidate.nextInterval = (memoryState, desiredRetention) => {
        const grade = candidate.findGrade(memoryState);
        const step = grade === undefined ? undefined : steps[grade];
        if (step !== undefined && step.intervalDays > 0) return step.intervalDays;
        return modelNextInterval(memoryState, desiredRetention);
      };

      next();
      const step = steps[ctx.input.grade];
      if (step !== undefined && step.intervalDays > 0) {
        ctx.scheduledDays = step.intervalDays;
        return;
      }
      if (ctx.input.card.state !== State.Review) {
        ctx.scheduledDays = modelNextInterval(
          candidate.step(ctx.input.grade),
          candidate.desiredRetention[ctx.input.grade]
        );
      }
    },
    review(ctx, next) {
      const steps = ctx.config.enableShortTerm
        ? customLearningSteps(ctx.config, ctx.input.card.state, ctx.input.card.learningStep)
        : {};
      next();

      const step = steps[ctx.input.grade];
      ctx.result.revlog.learningStep = ctx.input.card.learningStep;
      ctx.result.card.learningStep = 0;

      if (step !== undefined && step.intervalDays > 0 && step.intervalDays < ctx.config.graduatingInterval) {
        ctx.result.card.state = nextLearningState(ctx.input.card.state);
        ctx.result.card.scheduleStatus = "learning";
        ctx.result.card.learningStep = Math.max(0, step.nextStep);
      } else {
        ctx.result.card.state = State.Review;
        ctx.result.card.scheduleStatus = "review";
      }
    },
    rollback(ctx, next) {
      next();
      ctx.result.card.learningStep = ctx.input.revlog.learningStep;
    }
  }
});

const definition = defineScheduler({
  model: FSRS6Model,
  chrono: dateChrono
}).use(
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerStatsMiddleware,
  schedulerScheduledDaysMiddleware,
  customLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware
);

function make(retention = 0.9) {
  return definition.create({
    config: {
      weights: migrateFSRS6Parameters(FSRS6_DEFAULT_WEIGHTS),
      fractionalDays: false,
      enableShortTerm: true,
      numRelearningSteps: 1,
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
      rating === 1 ? "Again" : rating === 2 ? "Hard" : "Good",
      "state", card.state,
      "steps", card.learningStep,
      "review", result.revlog.reviewTime.toISOString(),
      "due", card.dueAt.toISOString(),
      "schedDays", card.scheduledDays,
      "stab", card.stability.toFixed(3),
      "diffDays", (card.dueAt - t) / 86400000
    );
  });
}

console.log("=== 2 Good + 1 Hard ===");
sim([3, 3, 2]);
console.log("=== 3 Good ===");
sim([3, 3, 3]);
console.log("=== 3 Good + 1 Hard ===");
sim([3, 3, 3, 2]);
console.log("=== 6 Good ===");
sim([3, 3, 3, 3, 3, 3]);
