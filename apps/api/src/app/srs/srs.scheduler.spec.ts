import { Rating, State, type Grade, type StepUnit } from "ts-fsrs";
import { FSRS7_DEFAULT_WEIGHTS } from "ts-fsrs/models/fsrs-7";
import { schedulerDefinition, type Card } from "./srs.service";

function makeScheduler() {
  return schedulerDefinition.create({
    config: {
      weights: [...FSRS7_DEFAULT_WEIGHTS],
      fractionalDays: true,
      enableShortTerm: true,
      desiredRetention: 0.9,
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

const now = () => new Date("2026-12-05T12:00:00.000Z");
const lastReview = () => new Date("2026-12-04T12:00:00.000Z");

type ParsedCard = ReturnType<typeof schedulerDefinition.schema.card.parse>;

function parseCard(overrides: Partial<Record<string, unknown>> = {}): ParsedCard {
  return schedulerDefinition.schema.card.parse({
    cardId: "card-1",
    dueAt: now(),
    lastReviewAt: lastReview(),
    stability: 2,
    stabilityFast: 1.6,
    difficulty: 5,
    scheduledDays: 1,
    learningStep: 0,
    reps: 2,
    lapses: 0,
    state: State.Review,
    scheduleStatus: "review",
    ...overrides
  });
}

function expectedModelInterval(
  scheduler: ReturnType<typeof makeScheduler>,
  card: ParsedCard,
  grade: Grade,
  reviewTime: Date
): number {
  const elapsedDays = card.state === State.New
    ? 0
    : scheduler.chrono.difference(card.lastReviewAt ?? card.dueAt, reviewTime);
  const memoryState = {
    stability: card.stability,
    stabilityFast: card.stabilityFast,
    difficulty: card.difficulty
  };
  const retrievability = scheduler.model.forgettingCurve(memoryState, elapsedDays);
  const nextMemoryState = scheduler.model.step({
    memoryState,
    rating: grade,
    elapsedDays,
    retrievability
  });
  return scheduler.model.nextInterval(nextMemoryState, scheduler.config.desiredRetention[grade]);
}

describe("Srs scheduler FSRS-7 integration", () => {
  it("keeps the three log timestamps distinct and preserves stabilityFast on rollback", () => {
    const scheduler = makeScheduler();
    const lastReviewAt = new Date("2026-01-01T00:00:00.000Z");
    const dueAt = new Date("2026-01-03T00:00:00.000Z");
    const reviewTime = new Date("2026-01-04T00:00:00.000Z");

    const card = schedulerDefinition.schema.card.parse({
      cardId: "card-1",
      dueAt,
      lastReviewAt,
      stability: 2,
      stabilityFast: 1.6,
      difficulty: 5,
      scheduledDays: 2,
      learningStep: 0,
      reps: 3,
      lapses: 0,
      state: State.Review,
      scheduleStatus: "review"
    });

    const result = scheduler.review({
      card,
      grade: Rating.Good,
      now: reviewTime
    });

    expect(result.revlog.lastReviewAt).toEqual(lastReviewAt);
    expect(result.revlog.dueAt).toEqual(dueAt);
    expect(result.revlog.reviewTime).toEqual(reviewTime);
    expect(result.revlog.stabilityFast).toBe(1.6);
    expect(result.revlog.stability).toBe(2);
    expect(result.revlog.difficulty).toBe(5);
    expect(result.card.lastReviewAt).toEqual(reviewTime);
    expect(result.card.stabilityFast).toBeGreaterThan(0);

    const restored = scheduler.rollback({
      card: result.card,
      revlog: result.revlog
    });

    expect(restored.dueAt).toEqual(dueAt);
    expect(restored.lastReviewAt).toEqual(lastReviewAt);
    expect(restored.state).toBe(State.Review);
    expect(restored.scheduleStatus).toBe("review");
    expect(restored.scheduledDays).toBe(2);
    expect(restored.stability).toBe(2);
    expect(restored.stabilityFast).toBe(1.6);
    expect(restored.difficulty).toBe(5);
    expect(restored.cardId).toBe("card-1");
    expect(restored.reps).toBe(3);
    expect(restored.lapses).toBe(0);
  });

  it("reviews all four grades from New with the native FSRS-7 step policy", () => {
    const scheduler = makeScheduler();
    const reviewTime = now();
    const card = scheduler.newCard({ now: reviewTime, cardId: "card-1" });

    expect(card.stabilityFast).toBe(0);

    const again = scheduler.review({ card, grade: Rating.Again, now: reviewTime });
    expect(again.card.state).toBe(State.Learning);
    expect(again.card.scheduleStatus).toBe("learning");
    expect(again.card.learningStep).toBe(0);
    expect(again.card.scheduledDays).toBeCloseTo(23 / 24, 10);
    expect(again.card.dueAt).toEqual(new Date(reviewTime.getTime() + 23 * 3600000));
    expect(again.revlog.stabilityFast).toBe(0);

    const hard = scheduler.review({ card, grade: Rating.Hard, now: reviewTime });
    expect(hard.card.state).toBe(State.Learning);
    expect(hard.card.scheduleStatus).toBe("learning");
    expect(hard.card.learningStep).toBe(0);
    expect(hard.card.scheduledDays).toBeCloseTo(23.5 / 24, 10);
    expect(hard.card.dueAt).toEqual(new Date(reviewTime.getTime() + 23.5 * 3600000));
    expect(hard.revlog.stabilityFast).toBe(0);

    const good = scheduler.review({ card, grade: Rating.Good, now: reviewTime });
    expect(good.card.state).toBe(State.Review);
    expect(good.card.scheduleStatus).toBe("review");
    expect(good.card.learningStep).toBe(0);
    expect(good.card.scheduledDays).toBe(1);
    expect(good.card.dueAt).toEqual(new Date(reviewTime.getTime() + 24 * 3600000));
    expect(good.revlog.stabilityFast).toBe(0);

    const easy = scheduler.review({ card, grade: Rating.Easy, now: reviewTime });
    expect(easy.card.state).toBe(State.Review);
    expect(easy.card.scheduleStatus).toBe("review");
    expect(easy.card.learningStep).toBe(0);
    expect(easy.card.scheduledDays).toBeGreaterThan(1);
    expect(easy.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, card, Rating.Easy, reviewTime),
      8
    );
    expect(easy.card.dueAt.getTime()).toBe(scheduler.chrono.add(reviewTime, easy.card.scheduledDays).getTime());
    expect(easy.card.stabilityFast).toBeGreaterThan(0);
    expect(easy.revlog.stabilityFast).toBe(0);
  });

  it("reviews all four grades from Learning on the first and last step", () => {
    const scheduler = makeScheduler();
    const reviewTime = now();

    const step0Card = parseCard({
      state: State.Learning,
      scheduleStatus: "learning",
      learningStep: 0,
      stability: 2,
      stabilityFast: 1.6,
      difficulty: 5,
      dueAt: reviewTime,
      lastReviewAt: lastReview()
    });

    const step0Again = scheduler.review({ card: step0Card, grade: Rating.Again, now: reviewTime });
    expect(step0Again.card.state).toBe(State.Learning);
    expect(step0Again.card.scheduleStatus).toBe("learning");
    expect(step0Again.card.learningStep).toBe(0);
    expect(step0Again.card.scheduledDays).toBeCloseTo(23 / 24, 10);
    expect(step0Again.revlog.stabilityFast).toBe(1.6);

    const step0Hard = scheduler.review({ card: step0Card, grade: Rating.Hard, now: reviewTime });
    expect(step0Hard.card.state).toBe(State.Learning);
    expect(step0Hard.card.scheduleStatus).toBe("learning");
    // Native FSRS-7 keeps the current learning step for Hard instead of advancing
    expect(step0Hard.card.learningStep).toBe(0);
    expect(step0Hard.card.scheduledDays).toBeCloseTo(23.5 / 24, 10);
    expect(step0Hard.revlog.stabilityFast).toBe(1.6);

    const step0Good = scheduler.review({ card: step0Card, grade: Rating.Good, now: reviewTime });
    expect(step0Good.card.state).toBe(State.Review);
    expect(step0Good.card.scheduleStatus).toBe("review");
    expect(step0Good.card.learningStep).toBe(0);
    expect(step0Good.card.scheduledDays).toBe(1);
    expect(step0Good.revlog.stabilityFast).toBe(1.6);

    const step0Easy = scheduler.review({ card: step0Card, grade: Rating.Easy, now: reviewTime });
    expect(step0Easy.card.state).toBe(State.Review);
    expect(step0Easy.card.scheduleStatus).toBe("review");
    expect(step0Easy.card.learningStep).toBe(0);
    expect(step0Easy.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, step0Card, Rating.Easy, reviewTime),
      8
    );
    expect(step0Easy.revlog.stabilityFast).toBe(1.6);

    const step1Card = parseCard({
      state: State.Learning,
      scheduleStatus: "learning",
      learningStep: 1,
      stability: 2,
      stabilityFast: 1.6,
      difficulty: 5,
      dueAt: reviewTime,
      lastReviewAt: lastReview()
    });

    const step1Again = scheduler.review({ card: step1Card, grade: Rating.Again, now: reviewTime });
    expect(step1Again.card.state).toBe(State.Learning);
    expect(step1Again.card.scheduleStatus).toBe("learning");
    expect(step1Again.card.learningStep).toBe(0);
    expect(step1Again.card.scheduledDays).toBeCloseTo(23 / 24, 10);
    expect(step1Again.revlog.learningStep).toBe(1);
    expect(step1Again.revlog.stabilityFast).toBe(1.6);

    const step1Hard = scheduler.review({ card: step1Card, grade: Rating.Hard, now: reviewTime });
    expect(step1Hard.card.state).toBe(State.Learning);
    expect(step1Hard.card.scheduleStatus).toBe("learning");
    expect(step1Hard.card.learningStep).toBe(1);
    expect(step1Hard.card.scheduledDays).toBeCloseTo(23.5 / 24, 10);
    expect(step1Hard.revlog.learningStep).toBe(1);
    expect(step1Hard.revlog.stabilityFast).toBe(1.6);

    const step1Good = scheduler.review({ card: step1Card, grade: Rating.Good, now: reviewTime });
    expect(step1Good.card.state).toBe(State.Review);
    expect(step1Good.card.scheduleStatus).toBe("review");
    expect(step1Good.card.learningStep).toBe(0);
    expect(step1Good.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, step1Card, Rating.Good, reviewTime),
      8
    );
    expect(step1Good.revlog.stabilityFast).toBe(1.6);

    const step1Easy = scheduler.review({ card: step1Card, grade: Rating.Easy, now: reviewTime });
    expect(step1Easy.card.state).toBe(State.Review);
    expect(step1Easy.card.scheduleStatus).toBe("review");
    expect(step1Easy.card.learningStep).toBe(0);
    expect(step1Easy.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, step1Card, Rating.Easy, reviewTime),
      8
    );
    expect(step1Easy.revlog.stabilityFast).toBe(1.6);
  });

  it("reviews all four grades from Review", () => {
    const scheduler = makeScheduler();
    const reviewTime = now();
    const card = parseCard({
      state: State.Review,
      scheduleStatus: "review",
      learningStep: 0,
      stability: 2,
      stabilityFast: 1.6,
      difficulty: 5,
      dueAt: reviewTime,
      lastReviewAt: lastReview()
    });

    const again = scheduler.review({ card, grade: Rating.Again, now: reviewTime });
    expect(again.card.state).toBe(State.Relearning);
    expect(again.card.scheduleStatus).toBe("learning");
    expect(again.card.learningStep).toBe(0);
    expect(again.card.scheduledDays).toBeCloseTo(23 / 24, 10);
    expect(again.card.lapses).toBe(1);
    expect(again.revlog.state).toBe(State.Review);
    expect(again.revlog.scheduleStatus).toBe("review");
    expect(again.revlog.stabilityFast).toBe(1.6);

    const hard = scheduler.review({ card, grade: Rating.Hard, now: reviewTime });
    expect(hard.card.state).toBe(State.Review);
    expect(hard.card.scheduleStatus).toBe("review");
    expect(hard.card.learningStep).toBe(0);
    expect(hard.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, card, Rating.Hard, reviewTime),
      8
    );
    expect(hard.revlog.stabilityFast).toBe(1.6);

    const good = scheduler.review({ card, grade: Rating.Good, now: reviewTime });
    expect(good.card.state).toBe(State.Review);
    expect(good.card.scheduleStatus).toBe("review");
    expect(good.card.learningStep).toBe(0);
    expect(good.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, card, Rating.Good, reviewTime),
      8
    );
    expect(good.revlog.stabilityFast).toBe(1.6);

    const easy = scheduler.review({ card, grade: Rating.Easy, now: reviewTime });
    expect(easy.card.state).toBe(State.Review);
    expect(easy.card.scheduleStatus).toBe("review");
    expect(easy.card.learningStep).toBe(0);
    expect(easy.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, card, Rating.Easy, reviewTime),
      8
    );
    expect(easy.card.scheduledDays).toBeGreaterThan(good.card.scheduledDays);
    expect(easy.revlog.stabilityFast).toBe(1.6);
  });

  it("reviews all four grades from Relearning", () => {
    const scheduler = makeScheduler();
    const reviewTime = now();
    const card = parseCard({
      state: State.Relearning,
      scheduleStatus: "learning",
      learningStep: 0,
      stability: 2,
      stabilityFast: 1.6,
      difficulty: 5,
      dueAt: reviewTime,
      lastReviewAt: lastReview()
    });

    const again = scheduler.review({ card, grade: Rating.Again, now: reviewTime });
    expect(again.card.state).toBe(State.Relearning);
    expect(again.card.scheduleStatus).toBe("learning");
    expect(again.card.learningStep).toBe(0);
    expect(again.card.scheduledDays).toBeCloseTo(23 / 24, 10);
    expect(again.revlog.state).toBe(State.Relearning);
    expect(again.revlog.stabilityFast).toBe(1.6);

    const hard = scheduler.review({ card, grade: Rating.Hard, now: reviewTime });
    expect(hard.card.state).toBe(State.Review);
    expect(hard.card.scheduleStatus).toBe("review");
    expect(hard.card.learningStep).toBe(0);
    // A single relearning step is stretched by 1.5x and graduates once it reaches a day
    expect(hard.card.scheduledDays).toBeCloseTo(1.5 * 23 / 24, 10);
    expect(hard.revlog.stabilityFast).toBe(1.6);

    const good = scheduler.review({ card, grade: Rating.Good, now: reviewTime });
    expect(good.card.state).toBe(State.Review);
    expect(good.card.scheduleStatus).toBe("review");
    expect(good.card.learningStep).toBe(0);
    expect(good.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, card, Rating.Good, reviewTime),
      8
    );
    expect(good.revlog.stabilityFast).toBe(1.6);

    const easy = scheduler.review({ card, grade: Rating.Easy, now: reviewTime });
    expect(easy.card.state).toBe(State.Review);
    expect(easy.card.scheduleStatus).toBe("review");
    expect(easy.card.learningStep).toBe(0);
    expect(easy.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, card, Rating.Easy, reviewTime),
      8
    );
    expect(easy.card.scheduledDays).toBeGreaterThan(good.card.scheduledDays);
    expect(easy.revlog.stabilityFast).toBe(1.6);
  });

  it("keeps fractional scheduledDays and due dates for same-day steps", () => {
    const scheduler = makeScheduler();
    const reviewTime = now();
    const card = scheduler.newCard({ now: reviewTime, cardId: "card-1" });

    expect(scheduler.config.fractionalDays).toBe(true);

    const again = scheduler.review({ card, grade: Rating.Again, now: reviewTime });
    expect(again.card.scheduledDays).toBeCloseTo(23 / 24, 10);
    expect(again.card.scheduledDays).toBeGreaterThan(0);
    expect(again.card.scheduledDays).toBeLessThan(1);
    expect(again.card.dueAt).toEqual(new Date(reviewTime.getTime() + 23 * 3600000));
    expect(again.card.dueAt.getTime()).toBe(
      scheduler.chrono.add(reviewTime, again.card.scheduledDays).getTime()
    );

    const hard = scheduler.review({ card, grade: Rating.Hard, now: reviewTime });
    expect(hard.card.scheduledDays).toBeCloseTo(23.5 / 24, 10);
    expect(hard.card.dueAt).toEqual(new Date(reviewTime.getTime() + 23.5 * 3600000));
    expect(hard.card.dueAt.getTime()).toBe(
      scheduler.chrono.add(reviewTime, hard.card.scheduledDays).getTime()
    );

    // Fractional pre-review scheduledDays are kept on the revlog
    const fractionalCard = parseCard({
      state: State.Review,
      scheduleStatus: "review",
      scheduledDays: 0.9583333333333334,
      dueAt: reviewTime
    });
    const fractionalRevlog = scheduler.review({ card: fractionalCard, grade: Rating.Good, now: reviewTime }).revlog;
    expect(fractionalRevlog.scheduledDays).toBe(0.9583333333333334);
  });

  it("uses fractional elapsed days for same-day reviews", () => {
    const scheduler = makeScheduler();
    const reviewTime = now();
    const sameDayLastReview = new Date("2026-12-05T06:00:00.000Z");
    const card = parseCard({
      state: State.Review,
      scheduleStatus: "review",
      dueAt: reviewTime,
      lastReviewAt: sameDayLastReview
    });

    expect(scheduler.chrono.difference(sameDayLastReview, reviewTime)).toBeCloseTo(0.25, 10);

    const result = scheduler.review({ card, grade: Rating.Good, now: reviewTime });

    expect(result.card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, card, Rating.Good, reviewTime),
      8
    );
    expect(result.card.scheduledDays % 1).not.toBe(0);
    expect(result.card.dueAt.getTime()).toBe(
      scheduler.chrono.add(reviewTime, result.card.scheduledDays).getTime()
    );
    expect(result.revlog.scheduledDays).toBe(1);
    expect(result.revlog.stabilityFast).toBe(1.6);
  });

  it("returns a four-candidate preview iterable for all grades", () => {
    const scheduler = makeScheduler();
    const reviewTime = now();
    const card = scheduler.newCard({ now: reviewTime, cardId: "card-1" });

    const candidates = [...scheduler.preview({ card, now: reviewTime })];

    expect(candidates).toHaveLength(4);
    expect(candidates.map((candidate) => candidate.grade)).toEqual([
      Rating.Again,
      Rating.Hard,
      Rating.Good,
      Rating.Easy
    ]);
    expect(candidates.map((candidate) => candidate.card.state)).toEqual([
      State.Learning,
      State.Learning,
      State.Review,
      State.Review
    ]);
    expect(candidates.map((candidate) => candidate.card.scheduleStatus)).toEqual([
      "learning",
      "learning",
      "review",
      "review"
    ]);
    expect(candidates[0].card.scheduledDays).toBeCloseTo(23 / 24, 10);
    expect(candidates[1].card.scheduledDays).toBeCloseTo(23.5 / 24, 10);
    expect(candidates[2].card.scheduledDays).toBe(1);
    expect(candidates[3].card.scheduledDays).toBeCloseTo(
      expectedModelInterval(scheduler, card, Rating.Easy, reviewTime),
      8
    );
    expect(candidates.every((candidate) => Number.isFinite(candidate.card.stabilityFast))).toBe(true);
    expect(candidates.every((candidate) => candidate.revlog.stabilityFast === 0)).toBe(true);

    const reviewCard = parseCard({
      state: State.Review,
      scheduleStatus: "review",
      dueAt: reviewTime
    });
    const reviewCandidates = [...scheduler.preview({ card: reviewCard, now: reviewTime })];

    expect(reviewCandidates.map((candidate) => candidate.card.state)).toEqual([
      State.Relearning,
      State.Review,
      State.Review,
      State.Review
    ]);
  });

  it("preserves stabilityFast and scheduling fields on rollback", () => {
    const scheduler = makeScheduler();
    const reviewTime = now();
    const card = parseCard({
      state: State.Learning,
      scheduleStatus: "learning",
      learningStep: 1,
      stability: 2,
      stabilityFast: 1.6,
      difficulty: 5,
      scheduledDays: 1,
      reps: 2,
      lapses: 0,
      dueAt: reviewTime,
      lastReviewAt: lastReview()
    });

    const result = scheduler.review({ card, grade: Rating.Hard, now: reviewTime });
    expect(result.revlog.stabilityFast).toBe(1.6);
    expect(result.revlog.learningStep).toBe(1);

    const restored = scheduler.rollback({ card: result.card, revlog: result.revlog });

    expect(restored.stability).toBe(2);
    expect(restored.stabilityFast).toBe(1.6);
    expect(restored.difficulty).toBe(5);
    expect(restored.dueAt).toEqual(card.dueAt);
    expect(restored.lastReviewAt).toEqual(card.lastReviewAt);
    expect(restored.state).toBe(State.Learning);
    expect(restored.scheduleStatus).toBe("learning");
    expect(restored.scheduledDays).toBe(1);
    expect(restored.learningStep).toBe(1);
    expect(restored.cardId).toBe("card-1");
    expect(restored.reps).toBe(2);
    expect(restored.lapses).toBe(0);
  });

  it("forgets a card while keeping its counters, card identity and FSRS-7 memory fields", () => {
    const scheduler = makeScheduler();
    const card = parseCard({
      state: State.Review,
      scheduleStatus: "review",
      dueAt: new Date("2026-01-05T00:00:00.000Z"),
      lastReviewAt: new Date("2026-01-02T00:00:00.000Z"),
      stability: 2,
      stabilityFast: 1.6,
      difficulty: 5,
      scheduledDays: 3,
      learningStep: 0,
      reps: 3,
      lapses: 1
    });
    const forgotten = scheduler.forget({ card, now: new Date("2026-01-10T00:00:00.000Z") });

    expect(forgotten.cardId).toBe("card-1");
    expect(forgotten.state).toBe(State.New);
    expect(forgotten.scheduleStatus).toBe("new");
    expect(forgotten.reps).toBe(3);
    expect(forgotten.lapses).toBe(1);
    expect(forgotten.stability).toBe(0);
    expect(forgotten.stabilityFast).toBe(0);
    expect(forgotten.difficulty).toBe(0);
    expect(forgotten.scheduledDays).toBe(0);
    expect(forgotten.learningStep).toBe(0);
    expect(forgotten.lastReviewAt).toBeNull();
  });
});

type SchedulingConfig = {
  name: string;
  learningSteps: StepUnit[];
  relearningSteps: StepUnit[];
  desiredRetention: number;
  maximumInterval: number;
  enableShortTerm: boolean;
  enableFuzz: boolean;
};

const schedulingConfigs: SchedulingConfig[] = [
  {
    name: "Four times a day",
    learningSteps: ["3h", "1d"],
    relearningSteps: ["3h"],
    desiredRetention: 0.9,
    maximumInterval: 36500,
    enableShortTerm: true,
    enableFuzz: false
  },
  {
    name: "Two times a day",
    learningSteps: ["6h", "1d"],
    relearningSteps: ["6h"],
    desiredRetention: 0.9,
    maximumInterval: 36500,
    enableShortTerm: true,
    enableFuzz: false
  },
  {
    name: "Once per day",
    learningSteps: ["23h", "1d"],
    relearningSteps: ["23h"],
    desiredRetention: 0.96,
    maximumInterval: 60,
    enableShortTerm: true,
    enableFuzz: false
  },
  {
    name: "Every two days",
    learningSteps: ["23h", "2d"],
    relearningSteps: ["23h"],
    desiredRetention: 0.9,
    maximumInterval: 36500,
    enableShortTerm: true,
    enableFuzz: false
  },
  {
    name: "Every four days",
    learningSteps: ["23h", "4d"],
    relearningSteps: ["23h"],
    desiredRetention: 0.9,
    maximumInterval: 36500,
    enableShortTerm: true,
    enableFuzz: false
  },
  {
    name: "Once per week",
    learningSteps: ["23h", "7d"],
    relearningSteps: ["23h"],
    desiredRetention: 0.9,
    maximumInterval: 36500,
    enableShortTerm: true,
    enableFuzz: false
  },
  {
    name: "Once per day with fuzzing",
    learningSteps: ["23h", "1d"],
    relearningSteps: ["23h"],
    desiredRetention: 0.96,
    maximumInterval: 60,
    enableShortTerm: true,
    enableFuzz: true
  },
  {
    name: "No short-term steps",
    learningSteps: ["23h", "1d"],
    relearningSteps: ["23h"],
    desiredRetention: 0.9,
    maximumInterval: 36500,
    enableShortTerm: false,
    enableFuzz: false
  }
];

function schedulerForConfig(config: SchedulingConfig) {
  return schedulerDefinition.create({
    config: {
      weights: [...FSRS7_DEFAULT_WEIGHTS],
      fractionalDays: true,
      enableShortTerm: config.enableShortTerm,
      desiredRetention: config.desiredRetention,
      learningSteps: config.learningSteps,
      relearningSteps: config.relearningSteps,
      graduatingInterval: 1,
      allowModelOverride: false,
      enableFuzz: config.enableFuzz,
      maximumInterval: config.maximumInterval,
      clearStatsOnForget: false
    }
  });
}

function ratingName(rating: Grade): string {
  if (rating === Rating.Again) return "Again";
  if (rating === Rating.Hard) return "Hard";
  if (rating === Rating.Good) return "Good";
  return "Easy";
}

const schedulingSimulationStart = new Date("2026-01-01T12:00:00.000Z");

describe("FSRS-7 scheduling configuration matrix", () => {
  const ratings: Grade[] = [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy];

  it("schedules Don't know sooner than Took a while for cards with up to 5 existing ratings across configurations", () => {
    const violations: string[] = [];

    for (const config of schedulingConfigs) {
      const scheduler = schedulerForConfig(config);

      const evaluate = (history: Grade[], card: Card) => {
        const reviewNow = card.dueAt;
        const again = scheduler.review({ card, grade: Rating.Again, now: reviewNow });
        const hard = scheduler.review({ card, grade: Rating.Hard, now: reviewNow });
        const historyLabel = history.map(ratingName).join(",") || "New";
        const label = `${config.name} [${historyLabel}]`;
        const againDays = again.card.scheduledDays;
        const hardDays = hard.card.scheduledDays;

        if (card.reps !== history.length) violations.push(`${label}: reps ${card.reps} does not match history length ${history.length}`);
        if (!Number.isFinite(againDays) || !Number.isFinite(hardDays)) violations.push(`${label}: non-finite interval (${againDays}, ${hardDays})`);
        if (againDays < 0 || hardDays < 0) violations.push(`${label}: negative interval (${againDays}, ${hardDays})`);
        if (againDays > config.maximumInterval || hardDays > config.maximumInterval) violations.push(`${label}: exceeds maximum interval ${config.maximumInterval} (${againDays}, ${hardDays})`);
        if (again.card.dueAt.getTime() !== scheduler.chrono.add(reviewNow, againDays).getTime()) violations.push(`${label}: Again dueAt does not match fractional scheduledDays`);
        if (hard.card.dueAt.getTime() !== scheduler.chrono.add(reviewNow, hardDays).getTime()) violations.push(`${label}: Hard dueAt does not match fractional scheduledDays`);
        if (againDays >= hardDays) violations.push(`${label}: Again ${againDays} is not sooner than Hard ${hardDays}`);
        if (again.card.dueAt.getTime() > hard.card.dueAt.getTime()) violations.push(`${label}: Again dueAt ${again.card.dueAt.toISOString()} is after Hard dueAt ${hard.card.dueAt.toISOString()}`);
      };

      const walk = (history: Grade[], card: Card) => {
        evaluate(history, card);
        if (history.length === 5) return;

        for (const rating of ratings) {
          const nextCard = scheduler.review({ card, grade: rating, now: card.dueAt }).card;
          walk([...history, rating], nextCard);
        }
      };

      walk([], scheduler.newCard({ now: schedulingSimulationStart, cardId: "sim-card" }));
    }

    expect(violations).toEqual([]);
  });

  it("schedules Don't know and Took a while from New at the configured cadence intervals", () => {
    const expected = [
      { name: "Four times a day", againDays: 3 / 24, hardDays: 13.5 / 24, hardState: State.Learning },
      { name: "Two times a day", againDays: 6 / 24, hardDays: 15 / 24, hardState: State.Learning },
      { name: "Once per day", againDays: 23 / 24, hardDays: 23.5 / 24, hardState: State.Learning },
      { name: "Every two days", againDays: 23 / 24, hardDays: 35.5 / 24, hardState: State.Review },
      { name: "Every four days", againDays: 23 / 24, hardDays: 59.5 / 24, hardState: State.Review },
      { name: "Once per week", againDays: 23 / 24, hardDays: 95.5 / 24, hardState: State.Review }
    ];

    for (const item of expected) {
      const config = schedulingConfigs.find((candidate) => candidate.name === item.name);
      if (!config) throw new Error(`Missing scheduling configuration ${item.name}`);

      const scheduler = schedulerForConfig(config);
      const card = scheduler.newCard({ now: schedulingSimulationStart, cardId: "sim-card" });
      const now = card.dueAt;
      const again = scheduler.review({ card, grade: Rating.Again, now });
      const hard = scheduler.review({ card, grade: Rating.Hard, now });

      expect(again.card.scheduledDays).toBeCloseTo(item.againDays, 10);
      expect(again.card.state).toBe(State.Learning);
      expect(hard.card.scheduledDays).toBeCloseTo(item.hardDays, 10);
      expect(hard.card.state).toBe(item.hardState);
      expect(again.card.dueAt.getTime()).toBe(scheduler.chrono.add(now, again.card.scheduledDays).getTime());
      expect(hard.card.dueAt.getTime()).toBe(scheduler.chrono.add(now, hard.card.scheduledDays).getTime());
    }
  });
});
