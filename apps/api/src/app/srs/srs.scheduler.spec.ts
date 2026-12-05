import { FSRS6_DEFAULT_WEIGHTS } from "ts-fsrs/models/fsrs-6";
import { Rating, State } from "ts-fsrs";
import { schedulerDefinition } from "./srs.service";

function makeScheduler() {
  return schedulerDefinition.create({
    config: {
      weights: [...FSRS6_DEFAULT_WEIGHTS],
      fractionalDays: false,
      enableShortTerm: true,
      numRelearningSteps: 1,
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

describe("Srs scheduler v6 integration", () => {
  it("keeps the three log timestamps distinct for an overdue review", () => {
    const scheduler = makeScheduler();
    const lastReviewAt = new Date("2026-01-01T00:00:00.000Z");
    const dueAt = new Date("2026-01-03T00:00:00.000Z");
    const reviewTime = new Date("2026-01-04T00:00:00.000Z");

    const card = schedulerDefinition.schema.card.parse({
      cardId: "card-1",
      dueAt,
      lastReviewAt,
      stability: 2,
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
    expect(result.card.lastReviewAt).toEqual(reviewTime);

    const restored = scheduler.rollback({
      card: result.card,
      revlog: result.revlog
    });

    expect(restored.dueAt).toEqual(dueAt);
    expect(restored.lastReviewAt).toEqual(lastReviewAt);
    expect(restored.state).toBe(State.Review);
    expect(restored.scheduledDays).toBe(2);
  });

  it("uses the model interval for non-Review cards without an applicable step", () => {
    const scheduler = makeScheduler();
    const now = new Date("2026-12-05T12:00:00.000Z");
    const lastReviewAt = new Date("2026-12-04T12:00:00.000Z");
    const card = schedulerDefinition.schema.card.parse({
      cardId: "card-1",
      dueAt: now,
      lastReviewAt,
      stability: 14.52881752,
      difficulty: 6.74045952,
      scheduledDays: 0,
      learningStep: 1,
      reps: 2,
      lapses: 0,
      state: State.Learning,
      scheduleStatus: "learning"
    });

    const result = scheduler.review({ card, grade: Rating.Hard, now });

    const elapsedDays = scheduler.chrono.difference(lastReviewAt, now);
    const memoryState = { stability: card.stability, difficulty: card.difficulty };
    const retrievability = scheduler.model.forgettingCurve(memoryState, elapsedDays);
    const nextMemoryState = scheduler.model.step({
      memoryState,
      rating: Rating.Hard,
      elapsedDays,
      retrievability
    });
    const modelInterval = scheduler.model.nextInterval(
      nextMemoryState,
      scheduler.config.desiredRetention[Rating.Hard]
    );

    expect(result.card.scheduledDays).toBe(modelInterval);
    expect(result.card.dueAt).toEqual(scheduler.chrono.add(now, modelInterval));
    expect(result.card.state).toBe(State.Review);
  });

  it("preserves the custom learning-step intervals", () => {
    const scheduler = makeScheduler();
    const now = new Date("2026-12-05T12:00:00.000Z");
    const card = scheduler.newCard({ now, cardId: "card-1" });

    const again = scheduler.review({ card, grade: Rating.Again, now });
    expect(again.card.dueAt).toEqual(new Date(now.getTime() + 23 * 3600000));
    expect(again.card.scheduledDays).toBe(0);
    expect(again.card.state).toBe(State.Learning);
    expect(again.card.learningStep).toBe(0);

    const hard = scheduler.review({ card, grade: Rating.Hard, now });
    expect(hard.card.dueAt).toEqual(new Date(now.getTime() + 23.5 * 3600000));
    expect(hard.card.scheduledDays).toBe(0);
    expect(hard.card.state).toBe(State.Learning);
    expect(hard.card.learningStep).toBe(1);

    const good = scheduler.review({ card, grade: Rating.Good, now });
    expect(good.card.dueAt).toEqual(new Date(now.getTime() + 24 * 3600000));
    expect(good.card.scheduledDays).toBe(1);
    expect(good.card.state).toBe(State.Review);
    expect(good.card.learningStep).toBe(0);
  });

  it("returns a four-candidate preview iterable", () => {
    const scheduler = makeScheduler();
    const now = new Date("2026-01-01T00:00:00.000Z");
    const card = scheduler.newCard({ now, cardId: "card-1" });

    const candidates = [...scheduler.preview({ card, now })];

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
  });

  it("forgets a card while keeping its counters and card identity", () => {
    const scheduler = makeScheduler();
    const now = new Date("2026-01-10T00:00:00.000Z");
    const card = schedulerDefinition.schema.card.parse({
      cardId: "card-1",
      dueAt: new Date("2026-01-05T00:00:00.000Z"),
      lastReviewAt: new Date("2026-01-02T00:00:00.000Z"),
      stability: 2,
      difficulty: 5,
      scheduledDays: 3,
      learningStep: 0,
      reps: 3,
      lapses: 1,
      state: State.Review,
      scheduleStatus: "review"
    });

    const forgotten = scheduler.forget({ card, now });

    expect(forgotten.cardId).toBe("card-1");
    expect(forgotten.state).toBe(State.New);
    expect(forgotten.scheduleStatus).toBe("new");
    expect(forgotten.reps).toBe(3);
    expect(forgotten.lapses).toBe(1);
  });
});
