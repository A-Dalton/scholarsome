import { Test } from "@nestjs/testing";
import { SrsState } from "@scholarsome/shared";
import { PrismaService } from "../providers/database/prisma/prisma.service";
import { SrsService } from "./srs.service";

describe("SrsService - getQueue", () => {
  let srsService: SrsService;

  // Only the Prisma operations used by getQueue are needed, as the service is
  // never instantiated against a real database within the tests
  let prisma: {
    user: { findUnique: jest.Mock };
    set: { findUnique: jest.Mock };
    cardSrsState: { findMany: jest.Mock };
  };

  beforeEach(async () => {
    prisma = {
      user: { findUnique: jest.fn() },
      set: { findUnique: jest.fn() },
      cardSrsState: { findMany: jest.fn() }
    };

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
    jest.restoreAllMocks();
  });

  function storedState(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      cardId: "card-1",
      dueAt: new Date("2026-10-01T00:00:00Z"),
      stability: 0,
      stabilityFast: 0,
      difficulty: 0,
      scheduledDays: 0,
      learningStep: 0,
      reps: 0,
      lapses: 0,
      state: 2,
      scheduleStatus: "review",
      lastReviewAt: null,
      modelVersion: "FSRS-7",
      ...overrides
    };
  }

  it("shuffles cards that share the same state and due date", async () => {
    prisma.user.findUnique.mockResolvedValue({ id: "user-1" });
    prisma.set.findUnique.mockResolvedValue({
      id: "set-1",
      authorId: "user-1",
      cards: [
        { id: "card-1", index: 0 },
        { id: "card-2", index: 1 },
        { id: "card-3", index: 2 }
      ]
    });
    // cards without a persisted state are new and all due now
    prisma.cardSrsState.findMany.mockResolvedValue([]);

    // the keys are drawn in the order the cards are retrieved, so card-2 is
    // shuffled ahead of card-1 and card-3
    jest.spyOn(Math, "random")
      .mockReturnValueOnce(0.5)
      .mockReturnValueOnce(0.1)
      .mockReturnValueOnce(0.9);

    const result = await srsService.getQueue("user-1", undefined, "set-1");

    expect(result?.cards.map((card) => card.card.id)).toEqual(["card-2", "card-1", "card-3"]);
  });

  it("keeps new cards first and cards with different due dates in ascending order", async () => {
    const hourInMs = 3600000;
    const soon = new Date(Date.now() - hourInMs);
    const later = new Date(Date.now() - 3 * hourInMs);

    prisma.user.findUnique.mockResolvedValue({ id: "user-1" });
    prisma.set.findUnique.mockResolvedValue({
      id: "set-1",
      authorId: "user-1",
      cards: [
        { id: "card-later", index: 0 },
        { id: "card-new", index: 1 },
        { id: "card-soon", index: 2 }
      ]
    });
    prisma.cardSrsState.findMany.mockResolvedValue([
      storedState({ cardId: "card-later", dueAt: later }),
      storedState({ cardId: "card-soon", dueAt: soon })
    ]);

    // the random keys are stacked against the expected order, so that only
    // the state and due date ordering can explain the result
    jest.spyOn(Math, "random")
      .mockReturnValueOnce(0.1)
      .mockReturnValueOnce(0.5)
      .mockReturnValueOnce(0.9);

    const result = await srsService.getQueue("user-1", undefined, "set-1");

    expect(result?.cards.map((card) => card.card.id)).toEqual(["card-new", "card-later", "card-soon"]);
    expect(result?.cards.map((card) => card.srs.state)).toEqual([SrsState.New, SrsState.Review, SrsState.Review]);
  });

  it("returns FSRS-7 new cards with stabilityFast and modelVersion", async () => {
    prisma.user.findUnique.mockResolvedValue({ id: "user-1" });
    prisma.set.findUnique.mockResolvedValue({
      id: "set-1",
      authorId: "user-1",
      cards: [{ id: "card-new", index: 0 }]
    });
    prisma.cardSrsState.findMany.mockResolvedValue([]);

    const result = await srsService.getQueue("user-1", undefined, "set-1");
    const srs = result?.cards[0].srs;

    expect(srs?.state).toBe(SrsState.New);
    expect(srs?.scheduleStatus).toBe("new");
    expect(srs?.modelVersion).toBe("FSRS-7");
    expect(srs?.stabilityFast).toBe(0);
    expect(srs?.stability).toBe(0);
    expect(srs?.difficulty).toBe(0);
  });

  it("parses FSRS-6 fallback rows with the FSRS-6 schema and keeps stabilityFast null", async () => {
    prisma.user.findUnique.mockResolvedValue({ id: "user-1" });
    prisma.set.findUnique.mockResolvedValue({
      id: "set-1",
      authorId: "user-1",
      cards: [{ id: "card-fsrs6", index: 0 }]
    });
    prisma.cardSrsState.findMany.mockResolvedValue([
      storedState({
        cardId: "card-fsrs6",
        dueAt: new Date(Date.now() - 3600000),
        stability: 2,
        stabilityFast: null,
        difficulty: 5,
        scheduledDays: 1,
        learningStep: 0,
        reps: 2,
        lapses: 0,
        state: 2,
        scheduleStatus: "review",
        lastReviewAt: new Date("2026-09-30T00:00:00Z"),
        modelVersion: "FSRS-6"
      })
    ]);

    const result = await srsService.getQueue("user-1", undefined, "set-1");
    const srs = result?.cards[0].srs;

    expect(result?.cards.map((card) => card.card.id)).toEqual(["card-fsrs6"]);
    expect(srs?.modelVersion).toBe("FSRS-6");
    expect(srs?.stabilityFast).toBeNull();
    expect(srs?.stability).toBe(2);
    expect(srs?.difficulty).toBe(5);
  });

  it("keeps FSRS-7 stored rows with their stabilityFast and modelVersion", async () => {
    prisma.user.findUnique.mockResolvedValue({ id: "user-1" });
    prisma.set.findUnique.mockResolvedValue({
      id: "set-1",
      authorId: "user-1",
      cards: [{ id: "card-fsrs7", index: 0 }]
    });
    prisma.cardSrsState.findMany.mockResolvedValue([
      storedState({
        cardId: "card-fsrs7",
        dueAt: new Date(Date.now() - 3600000),
        stability: 2,
        stabilityFast: 1.6,
        difficulty: 5,
        scheduledDays: 1,
        learningStep: 0,
        reps: 2,
        lapses: 0,
        state: 2,
        scheduleStatus: "review",
        lastReviewAt: new Date("2026-09-30T00:00:00Z"),
        modelVersion: "FSRS-7"
      })
    ]);

    const result = await srsService.getQueue("user-1", undefined, "set-1");
    const srs = result?.cards[0].srs;

    expect(result?.cards.map((card) => card.card.id)).toEqual(["card-fsrs7"]);
    expect(srs?.modelVersion).toBe("FSRS-7");
    expect(srs?.stabilityFast).toBe(1.6);
  });

  it("shuffles ties within each due date group without mixing the groups", async () => {
    const hourInMs = 3600000;
    const soon = new Date(Date.now() - 3 * hourInMs);
    const later = new Date(Date.now() - hourInMs);

    prisma.user.findUnique.mockResolvedValue({ id: "user-1" });
    prisma.set.findUnique.mockResolvedValue({
      id: "set-1",
      authorId: "user-1",
      cards: [
        { id: "review-a", index: 0 },
        { id: "review-b", index: 1 },
        { id: "review-c", index: 2 }
      ]
    });
    prisma.cardSrsState.findMany.mockResolvedValue([
      storedState({ cardId: "review-a", dueAt: soon }),
      storedState({ cardId: "review-b", dueAt: soon }),
      storedState({ cardId: "review-c", dueAt: later })
    ]);

    jest.spyOn(Math, "random")
      .mockReturnValueOnce(0.9)
      .mockReturnValueOnce(0.1)
      .mockReturnValueOnce(0.5);

    const result = await srsService.getQueue("user-1", undefined, "set-1");

    expect(result?.cards.map((card) => card.card.id)).toEqual(["review-b", "review-a", "review-c"]);
  });

  it("keeps cards that are not due yet out of the queue and counts them in the buckets", async () => {
    const hourInMs = 3600000;
    const due = new Date(Date.now() - hourInMs);
    const withinHour = new Date(Date.now() + 30 * 60000);
    const within4Hours = new Date(Date.now() + 2 * hourInMs);
    const within24Hours = new Date(Date.now() + 12 * hourInMs);
    const within72Hours = new Date(Date.now() + 48 * hourInMs);

    prisma.user.findUnique.mockResolvedValue({ id: "user-1" });
    prisma.set.findUnique.mockResolvedValue({
      id: "set-1",
      authorId: "user-1",
      cards: [
        { id: "card-due", index: 0 },
        { id: "card-1h", index: 1 },
        { id: "card-4h", index: 2 },
        { id: "card-24h", index: 3 },
        { id: "card-72h", index: 4 }
      ]
    });
    prisma.cardSrsState.findMany.mockResolvedValue([
      storedState({ cardId: "card-due", dueAt: due }),
      storedState({ cardId: "card-1h", dueAt: withinHour }),
      storedState({ cardId: "card-4h", dueAt: within4Hours }),
      storedState({ cardId: "card-24h", dueAt: within24Hours }),
      storedState({ cardId: "card-72h", dueAt: within72Hours })
    ]);

    const result = await srsService.getQueue("user-1", undefined, "set-1");

    // only the due card is scheduled for review, while every card that is not
    // due yet is only counted in the bucket of its distance to the due date
    expect(result?.cards.map((card) => card.card.id)).toEqual(["card-due"]);
    expect(result?.upcomingBuckets).toEqual({
      upcomingWithin1Hour: 1,
      upcomingWithin4Hours: 1,
      upcomingWithin24Hours: 1,
      upcomingWithin72Hours: 1
    });
  });
});
