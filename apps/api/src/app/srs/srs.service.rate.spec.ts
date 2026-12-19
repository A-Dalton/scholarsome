import { Test } from "@nestjs/testing";
import { SrsRating, SrsState } from "@scholarsome/shared";
import { PrismaService } from "../providers/database/prisma/prisma.service";
import { SrsService } from "./srs.service";

describe("SrsService - rate", () => {
  let srsService: SrsService;
  let stateRow: {
    cardId: string,
    dueAt: Date,
    stability: number,
    stabilityFast: number | null,
    difficulty: number,
    scheduledDays: number,
    learningStep: number,
    reps: number,
    lapses: number,
    state: number,
    scheduleStatus: string,
    lastReviewAt: Date | null,
    modelVersion: string
  } | null;

  const prisma = {
    user: { findUnique: jest.fn() },
    card: { findUnique: jest.fn() },
    cardSrsState: { findUnique: jest.fn(), upsert: jest.fn() },
    cardSrsReviewLog: { create: jest.fn() },
    $transaction: jest.fn()
  };

  beforeEach(async () => {
    stateRow = null;
    jest.clearAllMocks();

    prisma.user.findUnique.mockResolvedValue({
      srsRequestRetention: 0.96,
      srsMaximumInterval: 60,
      srsW: null,
      srsEnableFuzz: null,
      srsEnableShortTerm: true,
      srsLearningSteps: ["23h", "1d"],
      srsRelearningSteps: ["23h"]
    });
    prisma.card.findUnique.mockResolvedValue({
      id: "card-1",
      setId: "set-1",
      set: { authorId: "user-1" }
    });
    prisma.cardSrsState.findUnique.mockImplementation(() => Promise.resolve(stateRow));
    prisma.cardSrsState.upsert.mockResolvedValue({});
    prisma.cardSrsReviewLog.create.mockResolvedValue({});
    prisma.$transaction.mockResolvedValue([]);

    const module = await Test.createTestingModule({
      providers: [
        SrsService,
        {
          provide: PrismaService,
          useValue: prisma
        }
      ]
    }).compile();

    srsService = await module.get(SrsService);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /**
   * Replays a review history at the card's due date and returns the last delay
   * between the last review and the next due date.
   */
  async function replay(ratings: SrsRating[]): Promise<{
    state: number,
    learningStep: number,
    delayHours: number,
    scheduledDays: number,
    stabilityFast: number | null,
    modelVersion: string
  }> {
    stateRow = null;
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T00:00:00Z"));

    let lastReview = new Date("2026-10-01T00:00:00Z");

    for (const rating of ratings) {
      if (stateRow) jest.setSystemTime(stateRow.dueAt);

      const result = await srsService.rate("user-1", "card-1", rating);
      if (!result) throw new Error("rate returned null");

      lastReview = new Date(result.srs.lastReviewAt as string);
      stateRow = {
        cardId: "card-1",
        dueAt: new Date(result.srs.dueAt),
        stability: result.srs.stability,
        stabilityFast: result.srs.stabilityFast,
        difficulty: result.srs.difficulty,
        scheduledDays: result.srs.scheduledDays,
        learningStep: result.srs.learningStep,
        reps: result.srs.reps,
        lapses: result.srs.lapses,
        state: result.srs.state as number,
        scheduleStatus: result.srs.scheduleStatus,
        lastReviewAt: result.srs.lastReviewAt ? new Date(result.srs.lastReviewAt) : null,
        modelVersion: result.srs.modelVersion
      };
    }

    if (!stateRow) throw new Error("replay produced no state");

    return {
      state: stateRow.state,
      learningStep: stateRow.learningStep,
      delayHours: (stateRow.dueAt.getTime() - lastReview.getTime()) / 3600000,
      scheduledDays: stateRow.scheduledDays,
      stabilityFast: stateRow.stabilityFast,
      modelVersion: stateRow.modelVersion
    };
  }

  it("keeps cards rated Took a while on the current learning step instead of advancing", async () => {
    const hardHistory = await replay([
      SrsRating.Hard,
      SrsRating.Hard,
      SrsRating.Hard
    ]);

    expect(hardHistory.state).toBe(SrsState.Learning);
    expect(hardHistory.learningStep).toBe(0);
    expect(hardHistory.delayHours).toBeCloseTo(23.5, 10);
    expect(hardHistory.modelVersion).toBe("FSRS-7");
    expect(hardHistory.stabilityFast).not.toBeNull();

    // A Had to think rating graduates the card, while Hard never advances the step
    const goodHistory = await replay([SrsRating.Good]);
    expect(goodHistory.state).toBe(SrsState.Review);
    expect(goodHistory.delayHours).toBe(24);
  });

  it("keeps the current learning step for Hard on a card already on the second learning step", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T00:00:00Z"));
    stateRow = {
      cardId: "card-1",
      dueAt: new Date("2026-10-01T00:00:00Z"),
      stability: 2,
      stabilityFast: 1.6,
      difficulty: 5,
      scheduledDays: 1,
      learningStep: 1,
      reps: 2,
      lapses: 0,
      state: SrsState.Learning,
      scheduleStatus: "learning",
      lastReviewAt: new Date("2026-09-30T00:00:00Z"),
      modelVersion: "FSRS-7"
    };

    const result = await srsService.rate("user-1", "card-1", SrsRating.Hard);

    expect(result).not.toBeNull();
    expect(result?.srs.state).toBe(SrsState.Learning);
    expect(result?.srs.learningStep).toBe(1);
    expect(result?.srs.scheduledDays).toBeCloseTo(23.5 / 24, 10);
    expect(result?.srs.modelVersion).toBe("FSRS-7");
    expect(result?.srs.stabilityFast).not.toBeNull();
  });

  it("keeps a card rated Don't know on the first learning step", async () => {
    const result = await replay([SrsRating.Again]);

    expect(result.state).toBe(SrsState.Learning);
    expect(result.learningStep).toBe(0);
    expect(result.delayHours).toBe(23);
    expect(result.modelVersion).toBe("FSRS-7");
    expect(result.stabilityFast).not.toBeNull();
  });

  it("grows Had to think intervals gradually for the Once per day preset", async () => {
    // two Had to think ratings plus one Took a while keep the card in days, not months
    const few = await replay([SrsRating.Good, SrsRating.Good, SrsRating.Hard]);
    expect(few.delayHours).toBeLessThan(7 * 24);

    // six Had to think ratings approach one to two months, not years
    const six = await replay([
      SrsRating.Good,
      SrsRating.Good,
      SrsRating.Good,
      SrsRating.Good,
      SrsRating.Good,
      SrsRating.Good
    ]);
    expect(six.delayHours).toBeGreaterThanOrEqual(30 * 24);
    expect(six.delayHours).toBeLessThanOrEqual(60 * 24);
  });

  it("schedules Knew instantly ratings separately from Had to think", async () => {
    const easy = await replay([SrsRating.Easy]);
    const good = await replay([SrsRating.Good]);

    expect(easy.state).toBe(SrsState.Review);
    expect(good.state).toBe(SrsState.Review);
    expect(easy.delayHours).toBeGreaterThan(good.delayHours);
    expect(easy.delayHours).toBeGreaterThan(7 * 24);
    expect(easy.modelVersion).toBe("FSRS-7");
    expect(easy.stabilityFast).not.toBeNull();
    expect(typeof easy.stabilityFast).toBe("number");
  });

  it("persists FSRS-7 model version and stabilityFast on the state and review log", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T00:00:00Z"));

    const result = await srsService.rate("user-1", "card-1", SrsRating.Good);

    expect(result).not.toBeNull();
    expect(result?.srs.modelVersion).toBe("FSRS-7");
    expect(typeof result?.srs.stabilityFast).toBe("number");
    expect(result?.srs.scheduledDays).toBe(1);

    const upsertArg = (prisma.cardSrsState.upsert as jest.Mock).mock.calls[0][0];
    expect(upsertArg.create.modelVersion).toBe("FSRS-7");
    expect(typeof upsertArg.create.stabilityFast).toBe("number");
    expect(upsertArg.update.modelVersion).toBe("FSRS-7");
    expect(typeof upsertArg.update.stabilityFast).toBe("number");

    const logArg = (prisma.cardSrsReviewLog.create as jest.Mock).mock.calls[0][0];
    expect(logArg.data.modelVersion).toBe("FSRS-7");
    // a fresh card has no pre-review memory state yet
    expect(logArg.data.stabilityFast).toBe(0);
    expect(logArg.data.scheduledDays).toBe(0);
    expect(logArg.data.lastReviewAt).toBeNull();
    expect(logArg.data.dueAt).toEqual(new Date("2026-10-01T00:00:00Z"));
    expect(logArg.data.reviewTime).toEqual(new Date("2026-10-01T00:00:00Z"));
  });

  it("persists fractional FSRS-7 scheduledDays and pre-review values on the log", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T00:00:00Z"));

    const result = await srsService.rate("user-1", "card-1", SrsRating.Again);

    expect(result?.srs.modelVersion).toBe("FSRS-7");
    expect(result?.srs.scheduledDays).toBeCloseTo(23 / 24, 10);

    const upsertArg = (prisma.cardSrsState.upsert as jest.Mock).mock.calls[0][0];
    expect(upsertArg.create.scheduledDays).toBeCloseTo(23 / 24, 10);
    expect(upsertArg.update.scheduledDays).toBeCloseTo(23 / 24, 10);
    expect(upsertArg.update.modelVersion).toBe("FSRS-7");
    expect(typeof upsertArg.update.stabilityFast).toBe("number");

    const logArg = (prisma.cardSrsReviewLog.create as jest.Mock).mock.calls[0][0];
    expect(logArg.data.modelVersion).toBe("FSRS-7");
    expect(logArg.data.stabilityFast).toBe(0);
    expect(logArg.data.scheduledDays).toBe(0);
  });

  it("routes FSRS-6 fallback cards through FSRS-6 and keeps FSRS-6 logs", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-10-01T12:00:00Z"));
    stateRow = {
      cardId: "card-1",
      dueAt: new Date("2026-10-01T00:00:00Z"),
      stability: 2,
      stabilityFast: null,
      difficulty: 5,
      scheduledDays: 1,
      learningStep: 0,
      reps: 2,
      lapses: 0,
      state: SrsState.Review,
      scheduleStatus: "review",
      lastReviewAt: new Date("2026-09-30T00:00:00Z"),
      modelVersion: "FSRS-6"
    };

    const result = await srsService.rate("user-1", "card-1", SrsRating.Good);

    expect(result).not.toBeNull();
    expect(result?.srs.modelVersion).toBe("FSRS-6");
    expect(result?.srs.stabilityFast).toBeNull();
    expect(result?.srs.state).toBe(SrsState.Review);
    expect(result?.srs.scheduleStatus).toBe("review");
    expect(Number.isInteger(result?.srs.scheduledDays)).toBe(true);

    const upsertArg = (prisma.cardSrsState.upsert as jest.Mock).mock.calls[0][0];
    expect(upsertArg.update.modelVersion).toBe("FSRS-6");
    expect(upsertArg.update.stabilityFast).toBeNull();

    const logArg = (prisma.cardSrsReviewLog.create as jest.Mock).mock.calls[0][0];
    expect(logArg.data.modelVersion).toBe("FSRS-6");
    expect(logArg.data.stabilityFast).toBeNull();
    expect(logArg.data.scheduledDays).toBe(1);
  });

  it("maps multiple user configurations for already scheduled cards with five existing ratings", async () => {
    const now = new Date("2026-10-01T00:00:00Z");
    const lastReviewAt = new Date("2026-09-30T00:00:00Z");
    const configs = [
      { name: "Four times a day", requestRetention: 0.9, maximumInterval: 36500, enableFuzz: false, enableShortTerm: true, learningSteps: ["3h", "1d"], relearningSteps: ["3h"] },
      { name: "Two times a day", requestRetention: 0.9, maximumInterval: 36500, enableFuzz: false, enableShortTerm: true, learningSteps: ["6h", "1d"], relearningSteps: ["6h"] },
      { name: "Once per day", requestRetention: 0.96, maximumInterval: 60, enableFuzz: false, enableShortTerm: true, learningSteps: ["23h", "1d"], relearningSteps: ["23h"] },
      { name: "Every two days", requestRetention: 0.9, maximumInterval: 36500, enableFuzz: false, enableShortTerm: true, learningSteps: ["23h", "2d"], relearningSteps: ["23h"] },
      { name: "Every four days", requestRetention: 0.9, maximumInterval: 36500, enableFuzz: false, enableShortTerm: true, learningSteps: ["23h", "4d"], relearningSteps: ["23h"] },
      { name: "Once per week", requestRetention: 0.9, maximumInterval: 36500, enableFuzz: false, enableShortTerm: true, learningSteps: ["23h", "7d"], relearningSteps: ["23h"] },
      { name: "Once per day with fuzzing", requestRetention: 0.96, maximumInterval: 60, enableFuzz: true, enableShortTerm: true, learningSteps: ["23h", "1d"], relearningSteps: ["23h"] },
      { name: "No short-term steps", requestRetention: 0.9, maximumInterval: 36500, enableFuzz: false, enableShortTerm: false, learningSteps: ["23h", "1d"], relearningSteps: ["23h"] }
    ];
    const templates = [
      {
        cardId: "card-1",
        dueAt: now,
        stability: 2,
        stabilityFast: 1.6,
        difficulty: 5,
        scheduledDays: 1,
        learningStep: 0,
        reps: 5,
        lapses: 0,
        state: SrsState.Learning as number,
        scheduleStatus: "learning",
        lastReviewAt,
        modelVersion: "FSRS-7"
      },
      {
        cardId: "card-1",
        dueAt: now,
        stability: 2,
        stabilityFast: 1.6,
        difficulty: 5,
        scheduledDays: 1,
        learningStep: 0,
        reps: 5,
        lapses: 0,
        state: SrsState.Review as number,
        scheduleStatus: "review",
        lastReviewAt,
        modelVersion: "FSRS-7"
      }
    ];

    jest.useFakeTimers();
    jest.setSystemTime(now);

    for (const config of configs) {
      prisma.user.findUnique.mockResolvedValue({
        srsRequestRetention: config.requestRetention,
        srsMaximumInterval: config.maximumInterval,
        srsW: null,
        srsEnableFuzz: config.enableFuzz,
        srsEnableShortTerm: config.enableShortTerm,
        srsLearningSteps: config.learningSteps,
        srsRelearningSteps: config.relearningSteps
      });

      for (const template of templates) {
        stateRow = { ...template };
        const againResult = await srsService.rate("user-1", "card-1", SrsRating.Again);
        stateRow = { ...template };
        const hardResult = await srsService.rate("user-1", "card-1", SrsRating.Hard);

        if (!againResult || !hardResult) throw new Error(`rate returned null for ${config.name}`);

        expect(againResult.srs.modelVersion).toBe("FSRS-7");
        expect(hardResult.srs.modelVersion).toBe("FSRS-7");
        expect(typeof againResult.srs.stabilityFast).toBe("number");
        expect(typeof hardResult.srs.stabilityFast).toBe("number");
        expect(againResult.srs.scheduledDays).toBeLessThan(hardResult.srs.scheduledDays);
        expect(againResult.srs.scheduledDays).toBeGreaterThanOrEqual(0);
        expect(hardResult.srs.scheduledDays).toBeGreaterThanOrEqual(0);
        expect(againResult.srs.scheduledDays).toBeLessThanOrEqual(config.maximumInterval);
        expect(hardResult.srs.scheduledDays).toBeLessThanOrEqual(config.maximumInterval);
      }
    }
  });
});
