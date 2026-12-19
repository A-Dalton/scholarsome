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
import { dateChrono, defineScheduler, Rating, State, type Grade, type StepUnit } from "ts-fsrs";
import {
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerStatsMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware
} from "ts-fsrs/middlewares";
import { FSRS7_DEFAULT_WEIGHTS, FSRS7Model } from "ts-fsrs/models/fsrs-7";
// FSRS-6 fallback scheduler for cards whose history is incomplete
import { FSRS6_DEFAULT_WEIGHTS, FSRS6Model, migrateFSRS6Parameters } from "ts-fsrs/models/fsrs-6";
import { PrismaService } from "../providers/database/prisma/prisma.service";

export const FSRS7_MODEL_VERSION = "FSRS-7";
export const FSRS6_MODEL_VERSION = "FSRS-6";
export type SrsModelVersion = typeof FSRS7_MODEL_VERSION | typeof FSRS6_MODEL_VERSION;

const schedulerMiddlewares = [
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerStatsMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware
] as const;

export const schedulerDefinition = defineScheduler({
  model: FSRS7Model,
  chrono: dateChrono
}).use(...schedulerMiddlewares);

export type Scheduler = ReturnType<typeof schedulerDefinition.create>;
export type Card = ReturnType<Scheduler["newCard"]>;
export type Revlog = ReturnType<Scheduler["review"]>["revlog"];

// FSRS-6 cards with incomplete history stay on FSRS-6 and are routed through
// this internal fallback scheduler; they are parsed with its schema and carry
// no stabilityFast field.
const fsrs6SchedulerDefinition = defineScheduler({
  model: FSRS6Model,
  chrono: dateChrono
}).use(...schedulerMiddlewares);

type Fsrs6Scheduler = ReturnType<typeof fsrs6SchedulerDefinition.create>;
type Fsrs6Card = ReturnType<Fsrs6Scheduler["newCard"]>;
type Fsrs6Revlog = ReturnType<Fsrs6Scheduler["review"]>["revlog"];

type SchedulerConfigInput = Parameters<typeof schedulerDefinition.create>[0]["config"];
type Fsrs6SchedulerConfigInput = Parameters<typeof fsrs6SchedulerDefinition.create>[0]["config"];
type SrsUserConfig = {
  srsRequestRetention: number | null,
  srsMaximumInterval: number | null,
  srsW: Prisma.JsonValue | null,
  srsEnableFuzz: boolean | null,
  srsEnableShortTerm: boolean | null,
  srsLearningSteps: Prisma.JsonValue | null,
  srsRelearningSteps: Prisma.JsonValue | null
};

type CardStateData = {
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
};

type RevlogStateData = {
  state: number,
  scheduleStatus: string,
  dueAt: Date,
  lastReviewAt: Date | null,
  reviewTime: Date,
  stability: number,
  stabilityFast: number | null,
  difficulty: number,
  scheduledDays: number,
  learningStep: number,
  modelVersion: string
};

type ReviewOutcome = {
  srsState: SrsCardState,
  stateData: CardStateData,
  revlogData: RevlogStateData
};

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
   * Builds an independent FSRS-7 scheduler instance for one user's configuration.
   *
   * @param user User object containing the SRS parameter columns
   *
   * @returns ts-fsrs FSRS-7 scheduler
   */
  private buildFsrs7Scheduler(user: SrsUserConfig): Scheduler {
    return schedulerDefinition.create({
      config: this.buildSchedulerConfig(user, FSRS7_MODEL_VERSION)
    });
  }

  /**
   * Builds the FSRS-6 fallback scheduler for cards with incomplete history.
   *
   * @param user User object containing the SRS parameter columns
   *
   * @returns ts-fsrs FSRS-6 scheduler
   */
  private buildFsrs6Scheduler(user: SrsUserConfig): Fsrs6Scheduler {
    return fsrs6SchedulerDefinition.create({
      config: this.buildSchedulerConfig(user, FSRS6_MODEL_VERSION)
    });
  }

  /**
   * Parses the stored learning/relearning steps of the user, falling back to
   * the ONCE_PER_DAY defaults when the stored values are invalid
   *
   * @param value Value of a Prisma `Json` column
   *
   * @returns Valid steps or null
   */
  private parseSteps(value: Prisma.JsonValue | null): StepUnit[] | null {
    const parsed = this.parseJsonArray(value);
    if (parsed === null) return null;

    const isStep = (step: unknown): step is StepUnit => typeof step === "string" && /^\d+(?:\.\d+)?(?:m|h|d)$/.test(step);
    return parsed.every(isStep) ? parsed as StepUnit[] : null;
  }

  /**
   * Builds the scheduler configuration from the user columns.
   *
   * FSRS-7 always uses its native 34 default weights with fractional days, as
   * FSRS-6 weights cannot be reused or converted for FSRS-7. The FSRS-6
   * fallback preserves the stored FSRS-6 weights and non-fractional scheduling
   * so incomplete-history cards keep their FSRS-6 configuration.
   *
   * @param user User object containing the SRS parameter columns
   * @param modelVersion Model version to build the configuration for
   *
   * @returns Configuration accepted by the scheduler definition
   */
  private buildSchedulerConfig(user: SrsUserConfig, modelVersion: typeof FSRS7_MODEL_VERSION): SchedulerConfigInput;
  private buildSchedulerConfig(user: SrsUserConfig, modelVersion: typeof FSRS6_MODEL_VERSION): Fsrs6SchedulerConfigInput;
  private buildSchedulerConfig(user: SrsUserConfig, modelVersion: SrsModelVersion): SchedulerConfigInput | Fsrs6SchedulerConfigInput {
    const learningSteps = this.parseSteps(user.srsLearningSteps) ?? this.defaultLearningSteps;
    const relearningSteps = this.parseSteps(user.srsRelearningSteps) ?? this.defaultRelearningSteps;
    const common = {
      enableShortTerm: user.srsEnableShortTerm ?? true,
      desiredRetention: user.srsRequestRetention ?? 0.9,
      learningSteps,
      relearningSteps,
      graduatingInterval: 1,
      allowModelOverride: false,
      enableFuzz: user.srsEnableFuzz ?? false,
      maximumInterval: user.srsMaximumInterval ?? 36500,
      clearStatsOnForget: false
    };

    if (modelVersion === FSRS6_MODEL_VERSION) {
      const parsedW = this.parseJsonArray(user.srsW);
      const weights = parsedW !== null && parsedW.length > 0 && parsedW.every((n) => typeof n === "number")
        ? migrateFSRS6Parameters(parsedW as number[])
        : [...FSRS6_DEFAULT_WEIGHTS];

      return {
        ...common,
        fractionalDays: false,
        numRelearningSteps: relearningSteps.length,
        weights
      };
    }

    return {
      ...common,
      fractionalDays: true,
      weights: [...FSRS7_DEFAULT_WEIGHTS]
    };
  }

  private rowCardFields(state: PrismaCardSrsState) {
    const scheduleStatus = state.state === SrsState.New
      ? "new"
      : state.state === SrsState.Review ? "review" : "learning";

    return {
      cardId: state.cardId,
      dueAt: state.dueAt,
      lastReviewAt: state.state === SrsState.New ? null : state.lastReviewAt,
      scheduledDays: state.scheduledDays,
      learningStep: state.state === SrsState.New || state.state === SrsState.Review ? 0 : state.learningStep,
      reps: state.reps,
      lapses: state.lapses,
      state: state.state as number as State,
      scheduleStatus
    };
  }

  private rowToFsrs7Card(state: PrismaCardSrsState): Card {
    if (state.stabilityFast === null) {
      throw new Error(`FSRS-7 state for card ${state.cardId} is missing stabilityFast`);
    }

    return schedulerDefinition.schema.card.parse({
      ...this.rowCardFields(state),
      stability: state.stability,
      stabilityFast: state.stabilityFast,
      difficulty: state.difficulty
    });
  }

  private rowToFsrs6Card(state: PrismaCardSrsState): Fsrs6Card {
    return fsrs6SchedulerDefinition.schema.card.parse({
      ...this.rowCardFields(state),
      stability: state.stability,
      difficulty: state.difficulty
    });
  }

  /**
   * Converts a persisted `CardSrsState` row into a scheduler card, choosing the
   * schema of the row's model version.
   *
   * @param state `CardSrsState` row of the user and card
   *
   * @returns ts-fsrs scheduler `Card` object
   */
  private rowToFsrsCard(state: PrismaCardSrsState): Card | Fsrs6Card {
    return state.modelVersion === FSRS7_MODEL_VERSION
      ? this.rowToFsrs7Card(state)
      : this.rowToFsrs6Card(state);
  }

  /**
   * Converts a scheduler card into the data of a `CardSrsState` row,
   * without the user and card references
   *
   * @param card ts-fsrs scheduler card
   * @param modelVersion Model version of the card
   * @param stabilityFast Stability of the fast trace, or null for FSRS-6 cards
   *
   * @returns Data object for creating or updating a `CardSrsState` row
   */
  private fsrsCardToStateData<T extends Card | Fsrs6Card>(
    card: T,
    modelVersion: SrsModelVersion,
    stabilityFast: number | null
  ): CardStateData {
    return {
      dueAt: card.dueAt,
      stability: card.stability,
      stabilityFast,
      difficulty: card.difficulty,
      scheduledDays: card.scheduledDays,
      learningStep: card.learningStep,
      reps: card.reps,
      lapses: card.lapses,
      state: card.state as number,
      scheduleStatus: card.scheduleStatus,
      lastReviewAt: card.lastReviewAt ?? null,
      modelVersion
    };
  }

  /**
   * Converts a scheduler card into its serializable representation
   *
   * @param card ts-fsrs scheduler card
   * @param modelVersion Model version of the card
   * @param stabilityFast Stability of the fast trace, or null for FSRS-6 cards
   *
   * @returns `SrsCardState` object
   */
  private toSrsCardState<T extends Card | Fsrs6Card>(
    card: T,
    modelVersion: SrsModelVersion,
    stabilityFast: number | null
  ): SrsCardState {
    return {
      dueAt: card.dueAt.toISOString(),
      stability: card.stability,
      stabilityFast,
      difficulty: card.difficulty,
      scheduledDays: card.scheduledDays,
      learningStep: card.learningStep,
      reps: card.reps,
      lapses: card.lapses,
      // the numeric values of the ts-fsrs `State` enum map 1:1 to `SrsState`
      state: card.state as number as SrsState,
      scheduleStatus: card.scheduleStatus as SrsScheduleStatus,
      lastReviewAt: card.lastReviewAt ? card.lastReviewAt.toISOString() : null,
      modelVersion
    };
  }

  private revlogToStateData<T extends Revlog | Fsrs6Revlog>(
    revlog: T,
    modelVersion: SrsModelVersion,
    stabilityFast: number | null
  ): RevlogStateData {
    return {
      state: revlog.state as number,
      scheduleStatus: revlog.scheduleStatus,
      dueAt: revlog.dueAt,
      lastReviewAt: revlog.lastReviewAt,
      reviewTime: revlog.reviewTime,
      stability: revlog.stability,
      stabilityFast,
      difficulty: revlog.difficulty,
      scheduledDays: revlog.scheduledDays,
      learningStep: revlog.learningStep,
      modelVersion
    };
  }

  private queueCardState(cardId: string, state: PrismaCardSrsState | undefined, now: Date): { srs: SrsCardState, due: Date } {
    if (!state) {
      // cards without a persisted state are treated as FSRS-7 new cards
      const fsrsCard = schedulerDefinition.schema.card.parse({
        cardId,
        dueAt: now,
        lastReviewAt: null,
        stability: 0,
        stabilityFast: 0,
        difficulty: 0,
        scheduledDays: 0,
        learningStep: 0,
        reps: 0,
        lapses: 0,
        state: State.New,
        scheduleStatus: "new"
      });

      return { srs: this.toSrsCardState(fsrsCard, FSRS7_MODEL_VERSION, fsrsCard.stabilityFast), due: fsrsCard.dueAt };
    }

    if (state.modelVersion === FSRS7_MODEL_VERSION) {
      const fsrsCard = this.rowToFsrs7Card(state);
      return { srs: this.toSrsCardState(fsrsCard, FSRS7_MODEL_VERSION, fsrsCard.stabilityFast), due: fsrsCard.dueAt };
    }

    const fsrsCard = this.rowToFsrs6Card(state);
    return { srs: this.toSrsCardState(fsrsCard, FSRS6_MODEL_VERSION, null), due: fsrsCard.dueAt };
  }

  private reviewFsrs7Card(
    user: SrsUserConfig,
    cardId: string,
    stateRow: PrismaCardSrsState | null,
    rating: SrsRating,
    now: Date
  ): ReviewOutcome {
    const scheduler = this.buildFsrs7Scheduler(user);
    const currentCard = stateRow ? this.rowToFsrs7Card(stateRow) : scheduler.newCard({ now, cardId });
    const { card, revlog } = scheduler.review({ card: currentCard, now, grade: this.toGrade(rating) });

    return {
      srsState: this.toSrsCardState(card, FSRS7_MODEL_VERSION, card.stabilityFast),
      stateData: this.fsrsCardToStateData(card, FSRS7_MODEL_VERSION, card.stabilityFast),
      revlogData: this.revlogToStateData(revlog, FSRS7_MODEL_VERSION, revlog.stabilityFast)
    };
  }

  private reviewFsrs6Card(
    user: SrsUserConfig,
    stateRow: PrismaCardSrsState,
    rating: SrsRating,
    now: Date
  ): ReviewOutcome {
    const scheduler = this.buildFsrs6Scheduler(user);
    const { card, revlog } = scheduler.review({
      card: this.rowToFsrs6Card(stateRow),
      now,
      grade: this.toGrade(rating)
    });

    return {
      srsState: this.toSrsCardState(card, FSRS6_MODEL_VERSION, null),
      stateData: this.fsrsCardToStateData(card, FSRS6_MODEL_VERSION, null),
      revlogData: this.revlogToStateData(revlog, FSRS6_MODEL_VERSION, null)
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
    switch (rating) {
      case SrsRating.Again: return Rating.Again;
      case SrsRating.Hard: return Rating.Hard;
      case SrsRating.Good: return Rating.Good;
      case SrsRating.Easy: return Rating.Easy;
      default: return rating as number as Grade;
    }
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
      const { srs, due } = this.queueCardState(card.id, srsStateMap.get(card.id), now);

      cardMap.set(card.id, {
        card,
        srs,
        due,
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

    const stateRow = await this.prisma.cardSrsState.findUnique({
      where: {
        userId_cardId: {
          userId,
          cardId
        }
      }
    });

    const outcome = stateRow && stateRow.modelVersion !== FSRS7_MODEL_VERSION
      ? this.reviewFsrs6Card(user, stateRow, rating, now)
      : this.reviewFsrs7Card(user, cardId, stateRow, rating, now);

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
          ...outcome.stateData
        },
        update: outcome.stateData
      }),
      this.prisma.cardSrsReviewLog.create({
        data: {
          userId,
          cardId,
          setId: card.setId,
          rating,
          ...outcome.revlogData
        }
      })
    ]);

    return {
      cardId: card.id,
      rating,
      srs: outcome.srsState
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
        easyCount: 0,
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
          easyCount: 0,
          history: []
        };
        info.set(log.cardId, entry);
      }

      entry.totalReviews++;
      if (log.rating === SrsRating.Again) entry.againCount++;
      else if (log.rating === SrsRating.Hard) entry.hardCount++;
      else if (log.rating === SrsRating.Good) entry.goodCount++;
      else if (log.rating === SrsRating.Easy) entry.easyCount++;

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
        easyCount: 0,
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
