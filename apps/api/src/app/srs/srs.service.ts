import { Injectable } from "@nestjs/common";
import { Card as PrismaCard, CardSrsState as PrismaCardSrsState, Prisma } from "@scholarsome/prisma";
import {
  SrsCardReviewInfo,
  SrsCardState,
  SrsQueueData,
  SrsRating,
  SrsReviewData,
  SrsScheduleStatus,
  SrsSetReviewInfoData,
  SrsState,
  SrsUpcomingBuckets
} from "@scholarsome/shared";
import {
  ConvertStepUnitToMinutes,
  dateChrono,
  defineMiddleware,
  defineScheduler,
  Rating,
  State,
  type Grade,
  type StepUnit
} from "ts-fsrs";
import {
  learningStepFieldsSchema,
  learningStepsConfigSchema,
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerStatsMiddleware
} from "ts-fsrs/middlewares";
import { FSRS6_DEFAULT_WEIGHTS, FSRS6Model, migrateFSRS6Parameters } from "ts-fsrs/models/fsrs-6";
import { PrismaService } from "../providers/database/prisma/prisma.service";

type CustomLearningStep = {
  intervalDays: number;
  nextStep: number;
};

// The scheduler exposes the interval cache as a readonly property in its public
// type, but the middleware contract intentionally updates it in place.
type MutableReviewCandidate = {
  nextInterval: (memoryState: Readonly<Record<string, unknown>>, desiredRetention: number) => number;
  step: (grade: Grade) => Readonly<Record<string, unknown>>;
  findGrade: (memoryState: Readonly<Record<string, unknown>>) => Grade | undefined;
  desiredRetention: Record<Grade, number>;
};

/**
 * Reproduces the application's v5 learning-steps strategy: a card rated
 * "Took a while" advances to the next step (or repeats a single step with a
 * 1.5x delay), while a card rated "Knew right away" advances through the steps.
 * At the last step both ratings graduate with the FSRS model interval.
 */
function customLearningSteps(
  config: { learningSteps: ReadonlyArray<StepUnit>, relearningSteps: ReadonlyArray<StepUnit> },
  state: State,
  currentStep: number
): Partial<Record<Grade, CustomLearningStep>> {
  const steps = state === State.Relearning || state === State.Review ? config.relearningSteps : config.learningSteps;
  if (steps.length === 0 || currentStep >= steps.length) return {};

  const firstMinutes = ConvertStepUnitToMinutes(steps[0]);
  const result: Partial<Record<Grade, CustomLearningStep>> = {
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

function nextLearningState(state: State): State {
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
      const candidate = ctx.candidate as MutableReviewCandidate;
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

      // v5 applied the model interval directly for non-Review cards with no
      // applicable learning step. Do not apply the Review-state monotonic
      // interval policy to New/Learning/Relearning cards.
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

export const schedulerDefinition = defineScheduler({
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

export type Scheduler = ReturnType<typeof schedulerDefinition.create>;
export type Card = ReturnType<Scheduler["newCard"]>;
export type Revlog = ReturnType<Scheduler["review"]>["revlog"];
type SchedulerConfigInput = Parameters<typeof schedulerDefinition.create>[0]["config"];

@Injectable()
export class SrsService {
  constructor(
    private readonly prisma: PrismaService
  ) {}

  /**
   * Amount of reviews returned per card within its review history. The charts of
   * the UI only show the most recent reviews, so the cap keeps the response of
   * sets with many heavily reviewed cards small while `totalReviews` still
   * reflects every review of the card
   */
  private readonly reviewHistoryLimit = 50;

  /**
   * Collects the IDs of a folder and recursively all of its subfolders
   *
   * @param userId ID of the user the folders have to belong to
   * @param folderId ID of the folder to start the traversal at
   *
   * @returns Array of folder IDs, or null if the folder does not exist or does not belong to the user
   */
  private async collectFolderTreeIds(userId: string, folderId: string): Promise<string[] | null> {
    const folders = await this.prisma.folder.findMany({
      where: {
        authorId: userId
      },
      select: {
        id: true,
        parentFolderId: true
      }
    });

    if (!folders.some((f) => f.id === folderId)) return null;

    // map of parent folder IDs to their subfolder IDs
    const subfolderMap = new Map<string, string[]>();
    for (const folder of folders) {
      if (!folder.parentFolderId) continue;
      subfolderMap.set(folder.parentFolderId, [...subfolderMap.get(folder.parentFolderId) ?? [], folder.id]);
    }

    // depth-first traversal with a cycle guard, as parent/subfolder
    // relations are not strictly prevented from forming cycles
    const folderIds: string[] = [];
    const stack = [folderId];

    while (stack.length > 0) {
      const currentId = stack.pop() as string;
      if (folderIds.includes(currentId)) continue;

      folderIds.push(currentId);
      stack.push(...subfolderMap.get(currentId) ?? []);
    }

    return folderIds;
  }

  /**
   * Queries all sets that are connected to any of the given folders
   *
   * @param folderIds IDs of the folders to query the sets of
   *
   * @returns Array of `Set` objects including their cards
   */
  private async setsOfFolders(folderIds: string[]): Promise<Prisma.SetGetPayload<{ include: { cards: true } }>[]> {
    return this.prisma.set.findMany({
      where: {
        folders: {
          some: {
            id: { in: folderIds }
          }
        }
      },
      include: {
        cards: true
      }
    });
  }

  /**
   * Queries all sets of a user
   *
   * @param userId ID of the user to query the sets of
   *
   * @returns Array of `Set` objects including their cards
   */
  private async setsOfUser(userId: string): Promise<Prisma.SetGetPayload<{ include: { cards: true } }>[]> {
    return this.prisma.set.findMany({
      where: {
        authorId: userId
      },
      include: {
        cards: true
      }
    });
  }

  /**
   * Converts the stored JSON columns of the user into arrays.
   * Falls back to null on invalid values, in which case the ts-fsrs defaults are used.
   *
   * @param value Value of a Prisma `Json` column
   *
   * @returns Parsed array or null
   */
  private parseJsonArray(value: Prisma.JsonValue | null): unknown[] | null {
    if (value === null || value === undefined) return null;

    let parsed: unknown = value;
    if (typeof parsed === "string") {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        return null;
      }
    }

    return Array.isArray(parsed) ? parsed : null;
  }

  /**
   * Default SRS steps for cases where the values stored on the user are invalid,
   * matching the column defaults of the ONCE_PER_DAY cadence
   */
  private readonly defaultLearningSteps: StepUnit[] = ["23h", "1d"];
  private readonly defaultRelearningSteps: StepUnit[] = ["23h"];

  /**
   * Builds an independent scheduler instance for one user's configuration.
   * The reusable scheduler definition is kept at module scope.
   *
   * @param user User object containing the SRS parameter columns
   *
   * @returns ts-fsrs v6 scheduler
   */
  private buildScheduler(user: {
    srsRequestRetention: number | null,
    srsMaximumInterval: number | null,
    srsW: Prisma.JsonValue | null,
    srsEnableFuzz: boolean | null,
    srsEnableShortTerm: boolean | null,
    srsLearningSteps: Prisma.JsonValue | null,
    srsRelearningSteps: Prisma.JsonValue | null
  }): Scheduler {
    return schedulerDefinition.create({ config: this.buildSchedulerConfig(user) });
  }

  /**
   * Builds the v6 scheduler configuration from the user columns, preserving the
   * stored FSRS-6 weights, learning steps and scheduling policy.
   *
   * @param user User object containing the SRS parameter columns
   *
   * @returns Configuration accepted by the scheduler definition
   */
  private buildSchedulerConfig(user: {
    srsRequestRetention: number | null,
    srsMaximumInterval: number | null,
    srsW: Prisma.JsonValue | null,
    srsEnableFuzz: boolean | null,
    srsEnableShortTerm: boolean | null,
    srsLearningSteps: Prisma.JsonValue | null,
    srsRelearningSteps: Prisma.JsonValue | null
  }): SchedulerConfigInput {
    const parsedW = this.parseJsonArray(user.srsW);
    const parsedLearningSteps = this.parseJsonArray(user.srsLearningSteps);
    const parsedRelearningSteps = this.parseJsonArray(user.srsRelearningSteps);

    const isStep = (value: unknown): value is StepUnit => typeof value === "string" && /^\d+(?:m|h|d)$/.test(value);

    const weights = parsedW !== null && parsedW.length > 0 && parsedW.every((n) => typeof n === "number")
      ? migrateFSRS6Parameters(parsedW as number[])
      : [...FSRS6_DEFAULT_WEIGHTS];

    const learningSteps = parsedLearningSteps !== null && parsedLearningSteps.every(isStep)
      ? parsedLearningSteps as StepUnit[]
      : this.defaultLearningSteps;
    const relearningSteps = parsedRelearningSteps !== null && parsedRelearningSteps.every(isStep)
      ? parsedRelearningSteps as StepUnit[]
      : this.defaultRelearningSteps;

    return {
      weights,
      fractionalDays: false,
      enableShortTerm: user.srsEnableShortTerm ?? true,
      numRelearningSteps: relearningSteps.length,
      desiredRetention: user.srsRequestRetention ?? 0.9,
      learningSteps,
      relearningSteps,
      graduatingInterval: 1,
      allowModelOverride: false,
      enableFuzz: user.srsEnableFuzz ?? false,
      maximumInterval: user.srsMaximumInterval ?? 36500,
      // v5's forget() default kept counters; configure explicitly for v6 stats middleware
      clearStatsOnForget: false
    };
  }

  /**
   * Converts a persisted `CardSrsState` row into a v6 scheduler card.
   * Dates are validated by the scheduler's card schema.
   *
   * @param state `CardSrsState` row of the user and card
   *
   * @returns ts-fsrs v6 `Card` object
   */
  private rowToFsrsCard(state: PrismaCardSrsState): Card {
    const scheduleStatus = state.state === SrsState.New
      ? "new"
      : state.state === SrsState.Review ? "review" : "learning";

    return schedulerDefinition.schema.card.parse({
      cardId: state.cardId,
      dueAt: state.dueAt,
      lastReviewAt: state.state === SrsState.New ? null : state.lastReviewAt,
      stability: state.stability,
      difficulty: state.difficulty,
      scheduledDays: state.scheduledDays,
      learningStep: state.state === SrsState.New || state.state === SrsState.Review ? 0 : state.learningStep,
      reps: state.reps,
      lapses: state.lapses,
      state: state.state as number as State,
      scheduleStatus
    });
  }

  /**
   * Converts a v6 scheduler card into the data of a `CardSrsState` row,
   * without the user and card references
   *
   * @param card ts-fsrs v6 `Card` object
   *
   * @returns Data object for creating or updating a `CardSrsState` row
   */
  private fsrsCardToStateData(card: Card): {
    dueAt: Date,
    stability: number,
    difficulty: number,
    scheduledDays: number,
    learningStep: number,
    reps: number,
    lapses: number,
    state: number,
    scheduleStatus: string,
    lastReviewAt: Date | null
  } {
    return {
      dueAt: card.dueAt,
      stability: card.stability,
      difficulty: card.difficulty,
      scheduledDays: card.scheduledDays,
      learningStep: card.learningStep,
      reps: card.reps,
      lapses: card.lapses,
      state: card.state as number,
      scheduleStatus: card.scheduleStatus,
      lastReviewAt: card.lastReviewAt ?? null
    };
  }

  /**
   * Converts a v6 scheduler card into its serializable representation
   *
   * @param card ts-fsrs v6 `Card` object
   *
   * @returns `SrsCardState` object
   */
  private toSrsCardState(card: Card): SrsCardState {
    return {
      dueAt: card.dueAt.toISOString(),
      stability: card.stability,
      difficulty: card.difficulty,
      scheduledDays: card.scheduledDays,
      learningStep: card.learningStep,
      reps: card.reps,
      lapses: card.lapses,
      // the numeric values of the ts-fsrs `State` enum map 1:1 to `SrsState`
      state: card.state as number as SrsState,
      scheduleStatus: card.scheduleStatus as SrsScheduleStatus,
      lastReviewAt: card.lastReviewAt ? card.lastReviewAt.toISOString() : null
    };
  }

  /**
   * Converts a `SrsRating` into a ts-fsrs `Grade`, whose numeric
   * values map 1:1 to the `SrsRating` enum
   *
   * @param rating `SrsRating` to convert
   *
   * @returns ts-fsrs `Grade`
   */
  private toGrade(rating: SrsRating): Grade {
    return rating as number as Grade;
  }

  /**
   * Builds the review queue for a user.
   * When a set is given, it contains every card scheduled for review within
   * the set.
   * Otherwise, when a folder is given, it contains every card scheduled for
   * review within the folder and recursively within all of its subfolders.
   * When no set and no folder is given, it contains every card scheduled for
   * review across all sets of the user.
   * Cards are ordered new cards first, then by their due date. Cards sharing
   * both are ordered randomly. Additionally returns the upcoming review buckets
   * of the cards that are not due yet.
   *
   * @param userId ID of the user to build the queue for
   * @param folderId Optional, ID of the folder to build the queue of
   * @param setId Optional, ID of the set to build the queue of
   *
   * @returns `SrsQueueData` object, or null if the folder or set does not exist or does not belong to the user
   */
  async getQueue(userId: string, folderId?: string, setId?: string): Promise<SrsQueueData | null> {
    const now = new Date();

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true }
    });
    if (!user) return null;

    let sets: Prisma.SetGetPayload<{ include: { cards: true } }>[];

    if (setId) {
      // within a set, only the set itself is considered, and only if it belongs to the user
      const set = await this.prisma.set.findUnique({
        where: { id: setId },
        include: { cards: true }
      });
      if (!set || set.authorId !== userId) return null;

      sets = [set];
    } else if (folderId) {
      const folderIds = await this.collectFolderTreeIds(userId, folderId);
      if (!folderIds) return null;

      // within a folder, only the sets connected to the folder tree are considered
      sets = await this.setsOfFolders(folderIds);
    } else {
      // without a folder, the queue spans every set of the user
      sets = await this.setsOfUser(userId);
    }

    // a set can be connected to multiple folders of the tree, so cards have to be deduplicated
    const uniqueCards: PrismaCard[] = [];
    const seenCards = new Set<string>();
    for (const set of sets) {
      for (const card of set.cards) {
        if (seenCards.has(card.id)) continue;

        seenCards.add(card.id);
        uniqueCards.push(card);
      }
    }

    // batch load the persisted SRS states of the user for all cards
    const srsStates = await this.prisma.cardSrsState.findMany({
      where: {
        userId,
        cardId: {
          in: uniqueCards.map((card) => card.id)
        }
      }
    });
    const srsStateMap = new Map<string, PrismaCardSrsState>(srsStates.map((state) => [state.cardId, state]));

    // the random keys break ties between cards sharing their state and due
    // date, drawn once per card so that the sort comparator stays consistent
    const cardMap = new Map<string, { card: PrismaCard, srs: SrsCardState, due: Date, shuffle: number }>();
    for (const card of uniqueCards) {
      // cards without a persisted state are treated as new cards
      const state = srsStateMap.get(card.id);
      const fsrsCard = state
        ? this.rowToFsrsCard(state)
        : schedulerDefinition.schema.card.parse({
          cardId: card.id,
          dueAt: now,
          lastReviewAt: null,
          stability: 0,
          difficulty: 0,
          scheduledDays: 0,
          learningStep: 0,
          reps: 0,
          lapses: 0,
          state: State.New,
          scheduleStatus: "new"
        });

      cardMap.set(card.id, {
        card,
        srs: this.toSrsCardState(fsrsCard),
        due: fsrsCard.dueAt,
        shuffle: Math.random()
      });
    }

    const allCards = [...cardMap.values()];

    // only cards that are already due are part of the queue
    const dueCards = allCards.filter((c) => c.due.getTime() <= now.getTime());
    const notDueCards = allCards.filter((c) => c.due.getTime() > now.getTime());

    // new cards first, then ordered by their due date; cards sharing both are
    // ordered randomly, as a fixed order inherited from the study set would
    // be predictable and easier to memorize than the cards themselves
    dueCards.sort((a, b) => {
      if (a.srs.state !== b.srs.state) return a.srs.state - b.srs.state;
      if (a.due.getTime() !== b.due.getTime()) return a.due.getTime() - b.due.getTime();
      return a.shuffle - b.shuffle;
    });

    const hourInMs = 3600000;

    // amount of not yet due cards, bucketed by how far their due date is in the
    // future; cards due later than 72 hours are not part of any bucket
    const upcomingBuckets: SrsUpcomingBuckets = {
      upcomingWithin1Hour: notDueCards.filter((c) => c.due.getTime() - now.getTime() <= hourInMs).length,
      upcomingWithin4Hours: notDueCards.filter((c) => c.due.getTime() - now.getTime() > hourInMs && c.due.getTime() - now.getTime() <= 4 * hourInMs).length,
      upcomingWithin24Hours: notDueCards.filter((c) => c.due.getTime() - now.getTime() > 4 * hourInMs && c.due.getTime() - now.getTime() <= 24 * hourInMs).length,
      upcomingWithin72Hours: notDueCards.filter((c) => c.due.getTime() - now.getTime() > 24 * hourInMs && c.due.getTime() - now.getTime() <= 72 * hourInMs).length
    };

    return {
      cards: dueCards.map((c) => {
        return {
          card: c.card,
          srs: c.srs
        };
      }),
      upcomingBuckets
    };
  }

  /**
   * Applies a rating to a card within the SRS
   *
   * @param userId ID of the user reviewing the card
   * @param cardId ID of the card to rate
   * @param rating Rating to apply to the card
   *
   * @returns `SrsReviewData` object, or null if the card does not exist or does not belong to the user
   */
  async rate(userId: string, cardId: string, rating: SrsRating): Promise<SrsReviewData | null> {
    const now = new Date();

    const card = await this.prisma.card.findUnique({
      where: { id: cardId },
      include: {
        set: {
          select: { authorId: true }
        }
      }
    });
    if (!card || card.set.authorId !== userId) return null;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        srsRequestRetention: true,
        srsMaximumInterval: true,
        srsW: true,
        srsEnableFuzz: true,
        srsEnableShortTerm: true,
        srsLearningSteps: true,
        srsRelearningSteps: true
      }
    });
    if (!user) return null;

    const scheduler = this.buildScheduler(user);

    const stateRow = await this.prisma.cardSrsState.findUnique({
      where: {
        userId_cardId: {
          userId,
          cardId
        }
      }
    });
    const currentCard = stateRow ? this.rowToFsrsCard(stateRow) : scheduler.newCard({ now, cardId });

    const result = scheduler.review({ card: currentCard, now, grade: this.toGrade(rating) });

    const srsState = this.toSrsCardState(result.card);

    // persist the new card state and store the review log within a transaction,
    // so that the history always matches the stored state
    await this.prisma.$transaction([
      this.prisma.cardSrsState.upsert({
        where: {
          userId_cardId: {
            userId,
            cardId
          }
        },
        create: {
          userId,
          cardId,
          ...this.fsrsCardToStateData(result.card)
        },
        update: this.fsrsCardToStateData(result.card)
      }),
      this.prisma.cardSrsReviewLog.create({
        data: {
          userId,
          cardId,
          setId: card.setId,
          rating,
          state: result.revlog.state as number,
          scheduleStatus: result.revlog.scheduleStatus,
          dueAt: result.revlog.dueAt,
          lastReviewAt: result.revlog.lastReviewAt,
          reviewTime: result.revlog.reviewTime,
          stability: result.revlog.stability,
          difficulty: result.revlog.difficulty,
          scheduledDays: result.revlog.scheduledDays,
          learningStep: result.revlog.learningStep
        }
      })
    ]);

    return {
      cardId: card.id,
      rating,
      srs: srsState
    };
  }

  /**
   * Gets the review information of the authenticated user for the cards of a set,
   * including the current SRS state, the rating counts and the review history of
   * every card of the set that has already been reviewed
   *
   * @param userId ID of the user to get the review information for
   * @param setId ID of the set to get the review information of
   *
   * @returns `SrsSetReviewInfoData` object, or null if the set does not exist or does not belong to the user
   */
  async getSetReviewInfo(userId: string, setId: string): Promise<SrsSetReviewInfoData | null> {
    const set = await this.prisma.set.findUnique({
      where: { id: setId },
      select: {
        authorId: true,
        cards: {
          select: {
            id: true,
            index: true
          }
        }
      }
    });
    if (!set || set.authorId !== userId) return null;

    const cardIds = set.cards.map((card) => card.id);

    const info = new Map<string, SrsCardReviewInfo>();

    // the states hold the current scheduling of the cards, while the review
    // logs below hold the history the statistics are aggregated from
    const states = await this.prisma.cardSrsState.findMany({
      where: {
        userId,
        cardId: { in: cardIds }
      }
    });
    for (const state of states) {
      info.set(state.cardId, {
        cardId: state.cardId,
        dueAt: state.dueAt.toISOString(),
        state: state.state as SrsState,
        scheduleStatus: state.scheduleStatus as SrsScheduleStatus,
        lapses: state.lapses,
        lastReviewAt: state.lastReviewAt ? state.lastReviewAt.toISOString() : null,
        totalReviews: 0,
        againCount: 0,
        hardCount: 0,
        goodCount: 0,
        history: []
      });
    }

    const logs = await this.prisma.cardSrsReviewLog.findMany({
      where: {
        userId,
        setId
      },
      orderBy: { reviewTime: "asc" }
    });
    for (const log of logs) {
      let entry = info.get(log.cardId);
      if (!entry) {
        // the logs of a card can exist without a state, e.g. when the state
        // row was removed while the logs were kept, so the entry is rebuilt
        // from the logs alone
        entry = {
          cardId: log.cardId,
          dueAt: null,
          state: null,
          scheduleStatus: null,
          lapses: 0,
          lastReviewAt: null,
          totalReviews: 0,
          againCount: 0,
          hardCount: 0,
          goodCount: 0,
          history: []
        };
        info.set(log.cardId, entry);
      }

      entry.totalReviews++;
      if (log.rating === SrsRating.Again) entry.againCount++;
      else if (log.rating === SrsRating.Hard) entry.hardCount++;
      else entry.goodCount++;

      entry.lastReviewAt = log.reviewTime.toISOString();
      entry.history.push({
        rating: log.rating,
        state: log.state as SrsState,
        scheduleStatus: log.scheduleStatus as SrsScheduleStatus,
        reviewTime: log.reviewTime.toISOString(),
        dueAt: log.dueAt ? log.dueAt.toISOString() : null,
        lastReviewAt: log.lastReviewAt ? log.lastReviewAt.toISOString() : null,
        scheduledDays: log.scheduledDays
      });
    }

    // cards without a state and reviews are included as new, so that the UI
    // can show the review information of every card of the set
    const reviewedCardIds = new Set(info.keys());
    for (const card of set.cards) {
      if (reviewedCardIds.has(card.id)) continue;

      info.set(card.id, {
        cardId: card.id,
        dueAt: null,
        state: SrsState.New,
        scheduleStatus: "new",
        lapses: 0,
        lastReviewAt: null,
        totalReviews: 0,
        againCount: 0,
        hardCount: 0,
        goodCount: 0,
        history: []
      });
    }

    // only the most recent reviews are needed for the charts of the UI
    for (const entry of info.values()) {
      if (entry.history.length > this.reviewHistoryLimit) {
        entry.history = entry.history.slice(-this.reviewHistoryLimit);
      }
    }

    // the cards are returned in the order of the set
    const order = new Map(set.cards.map((card) => [card.id, card.index]));
    const cards = [...info.values()].sort((a, b) => (order.get(a.cardId) ?? 0) - (order.get(b.cardId) ?? 0));

    return { cards };
  }
}
