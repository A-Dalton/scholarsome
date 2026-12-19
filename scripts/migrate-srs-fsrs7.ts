/**
 * Migrates CardSrsState rows from FSRS-6 to FSRS-7 after the schema migration
 * has added modelVersion, stabilityFast and fractional scheduledDays.
 *
 * - DRY_RUN=true prints a report and never writes.
 * - The migration is idempotent: rows already marked FSRS-7 are skipped.
 * - Historical CardSrsReviewLog rows are never modified.
 * - Learned cards are replayed from all of their non-Manual review logs, so a
 *   card whose history is incomplete stays routable through the FSRS-6 fallback.
 *
 * Usage:
 *   DRY_RUN=true node scripts/migrate-srs-fsrs7.ts
 *   node scripts/migrate-srs-fsrs7.ts
 */
require("dotenv").config({ quiet: true });

const mysql = require("mysql2/promise");
const { dateChrono, defineScheduler, Rating, State } = require("ts-fsrs");
const {
  schedulerDesiredRetentionMiddleware,
  schedulerFuzzingMiddleware,
  schedulerMaximumIntervalMiddleware,
  schedulerMonotonicIntervalMiddleware,
  schedulerScheduledDaysMiddleware,
  schedulerLearningStepsMiddleware,
  schedulerStatsMiddleware
} = require("ts-fsrs/middlewares");
const { FSRS7_DEFAULT_WEIGHTS, FSRS7Model } = require("ts-fsrs/models/fsrs-7");
const { Reschedule } = require("ts-fsrs/reschedule");

type StepUnit = string;
type Rating = number;
type State = number;

const FSRS7_MODEL_VERSION = "FSRS-7";
const FSRS6_MODEL_VERSION = "FSRS-6";

const schedulerDefinition = defineScheduler({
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

const DEFAULT_LEARNING_STEPS: StepUnit[] = ["23h", "1d"];
const DEFAULT_RELEARNING_STEPS: StepUnit[] = ["23h"];

type CardStateRow = {
  id: string;
  userId: string;
  cardId: string;
  dueAt: string;
  stability: number;
  stabilityFast: number | null;
  difficulty: number;
  scheduledDays: number;
  learningStep: number;
  reps: number;
  lapses: number;
  state: number;
  scheduleStatus: string;
  lastReviewAt: string | null;
  modelVersion: string | null;
};

type ReviewLogRow = {
  userId: string;
  cardId: string;
  rating: number;
  state: number;
  reviewTime: string;
};

type UserRow = {
  id: string;
  srsRequestRetention: number | null;
  srsMaximumInterval: number | null;
  srsEnableFuzz: number | boolean | null;
  srsEnableShortTerm: number | boolean | null;
  srsLearningSteps: unknown;
  srsRelearningSteps: unknown;
};

type PlannedUpdate = {
  id: string;
  modelVersion: string;
  stability?: number;
  stabilityFast?: number | null;
  difficulty?: number;
};

function parseJsonArray(value: unknown): unknown[] | null {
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

function parseSteps(value: unknown): StepUnit[] | null {
  const parsed = parseJsonArray(value);
  if (parsed === null) return null;

  const isStep = (step: unknown): step is StepUnit => typeof step === "string" && /^\d+(?:\.\d+)?(?:m|h|d)$/.test(step);
  return parsed.every(isStep) ? parsed as StepUnit[] : null;
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value === "1" || value.toLowerCase() === "true";
  return fallback;
}

function toDate(value: string | Date | null): Date | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value : new Date(value);
}

function requireDate(value: string | Date | null): Date {
  const date = toDate(value);
  if (!date) throw new Error("Expected a valid date value");
  return date;
}

function buildFsrs7Config(user: UserRow) {
  const learningSteps = parseSteps(user.srsLearningSteps) ?? DEFAULT_LEARNING_STEPS;
  const relearningSteps = parseSteps(user.srsRelearningSteps) ?? DEFAULT_RELEARNING_STEPS;

  return {
    weights: [...FSRS7_DEFAULT_WEIGHTS],
    fractionalDays: true,
    enableShortTerm: asBoolean(user.srsEnableShortTerm, true),
    desiredRetention: user.srsRequestRetention ?? 0.9,
    learningSteps,
    relearningSteps,
    graduatingInterval: 1,
    allowModelOverride: false,
    enableFuzz: asBoolean(user.srsEnableFuzz, false),
    maximumInterval: user.srsMaximumInterval ?? 36500,
    clearStatsOnForget: false
  };
}

function cardLogKey(userId: string, cardId: string): string {
  return userId + "\u0000" + cardId;
}

async function main(): Promise<void> {
  const dryRunEnv = process.env.DRY_RUN;
  const dryRun = dryRunEnv !== undefined
    && dryRunEnv !== ""
    && dryRunEnv !== "0"
    && dryRunEnv.toLowerCase() !== "false";

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL environment variable is required");

  const url = new URL(databaseUrl);
  const connection = await mysql.createConnection({
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\/+/, "")),
    dateStrings: true
  });

  try {
    const [rawStates] = await connection.query(
      "SELECT `id`, `userId`, `cardId`, `dueAt`, `stability`, `stabilityFast`, `difficulty`, `scheduledDays`, `learningStep`, `reps`, `lapses`, `state`, `scheduleStatus`, `lastReviewAt`, `modelVersion` FROM `CardSrsState` ORDER BY `id` ASC"
    );
    const states = rawStates as CardStateRow[];

    const [rawLogs] = await connection.query(
      "SELECT `userId`, `cardId`, `rating`, `state`, `reviewTime` FROM `CardSrsReviewLog` ORDER BY `userId` ASC, `cardId` ASC, `reviewTime` ASC"
    );
    const logsByCard = new Map<string, ReviewLogRow[]>();
    for (const log of rawLogs as ReviewLogRow[]) {
      const key = cardLogKey(log.userId, log.cardId);
      const logs = logsByCard.get(key);
      if (logs) logs.push(log);
      else logsByCard.set(key, [log]);
    }

    const [rawUsers] = await connection.query(
      "SELECT `id`, `srsRequestRetention`, `srsMaximumInterval`, `srsEnableFuzz`, `srsEnableShortTerm`, `srsLearningSteps`, `srsRelearningSteps` FROM `User`"
    );
    const usersById = new Map<string, UserRow>((rawUsers as UserRow[]).map((user) => [user.id, user]));

    const schedulersByUser = new Map<string, ReturnType<typeof schedulerDefinition.create>>();
    const schedulerForUser = (user: UserRow) => {
      const existing = schedulersByUser.get(user.id);
      if (existing) return existing;
      const created = schedulerDefinition.create({ config: buildFsrs7Config(user) });
      schedulersByUser.set(user.id, created);
      return created;
    };

    const stateCounts = { New: 0, Learning: 0, Review: 0, Relearning: 0 };
    for (const state of states) {
      const numericState = Number(state.state);
      if (numericState === State.New) stateCounts.New++;
      else if (numericState === State.Learning) stateCounts.Learning++;
      else if (numericState === State.Review) stateCounts.Review++;
      else if (numericState === State.Relearning) stateCounts.Relearning++;
    }

    const report = {
      dryRun,
      generatedAt: new Date().toISOString(),
      totalCardSrsStateRows: states.length,
      stateCounts,
      alreadyFsrs7Cards: 0,
      newCardsMigratedToFsrs7: 0,
      learnedCardsMigratedToFsrs7: 0,
      cardsMigratedToFsrs7: 0,
      cardsKeptOnFsrs6: 0,
      history: {
        completeLearnedCards: 0,
        missingOrEmptyHistoryCards: 0,
        manualOnlyHistoryCards: 0,
        latestReviewTimeMismatchCards: 0,
        repsMismatchCards: 0,
        firstReviewStateNotNewCards: 0
      },
      plannedUpdates: 0,
      appliedUpdates: 0
    };

    const updates: PlannedUpdate[] = [];

    const planFsrs6Update = (state: CardStateRow) => {
      if (state.modelVersion !== FSRS6_MODEL_VERSION || state.stabilityFast !== null) {
        updates.push({ id: state.id, modelVersion: FSRS6_MODEL_VERSION });
      }
    };

    for (const state of states) {
      if (state.modelVersion === FSRS7_MODEL_VERSION) {
        report.alreadyFsrs7Cards++;
        continue;
      }

      const numericState = Number(state.state);
      const user = usersById.get(state.userId);
      if (!user) throw new Error(`User ${state.userId} not found for CardSrsState ${state.id}`);
      const scheduler = schedulerForUser(user);

      if (numericState === State.New) {
        // Initialize FSRS-7 memory defaults from a fresh card and keep the
        // persisted scheduling fields unchanged.
        const freshCard = scheduler.newCard({ now: new Date(), cardId: state.cardId });
        const card = schedulerDefinition.schema.card.parse({
          cardId: state.cardId,
          dueAt: toDate(state.dueAt),
          lastReviewAt: toDate(state.lastReviewAt),
          stability: freshCard.stability,
          stabilityFast: freshCard.stabilityFast,
          difficulty: freshCard.difficulty,
          scheduledDays: Number(state.scheduledDays),
          learningStep: Number(state.learningStep),
          reps: Number(state.reps),
          lapses: Number(state.lapses),
          state: numericState as State,
          scheduleStatus: state.scheduleStatus
        });

        updates.push({
          id: state.id,
          stability: card.stability,
          stabilityFast: card.stabilityFast,
          difficulty: card.difficulty,
          modelVersion: FSRS7_MODEL_VERSION
        });
        report.newCardsMigratedToFsrs7++;
        report.cardsMigratedToFsrs7++;
        continue;
      }

      const cardLogs = logsByCard.get(cardLogKey(state.userId, state.cardId)) ?? [];
      if (cardLogs.length === 0) {
        report.history.missingOrEmptyHistoryCards++;
        report.cardsKeptOnFsrs6++;
        planFsrs6Update(state);
        continue;
      }

      const manualLogs = cardLogs.filter((log) => Number(log.rating) === Rating.Manual);
      if (manualLogs.length === cardLogs.length) {
        report.history.manualOnlyHistoryCards++;
        report.cardsKeptOnFsrs6++;
        planFsrs6Update(state);
        continue;
      }

      // If manual forget/reset events exist, use the history after the latest reset.
      let historyLogs = cardLogs;
      if (manualLogs.length > 0) {
        const latestResetTime = requireDate(manualLogs[manualLogs.length - 1].reviewTime);
        historyLogs = cardLogs.filter((log) =>
          Number(log.rating) !== Rating.Manual &&
          requireDate(log.reviewTime).getTime() > latestResetTime.getTime()
        );
        if (historyLogs.length === 0) {
          report.history.missingOrEmptyHistoryCards++;
          report.cardsKeptOnFsrs6++;
          planFsrs6Update(state);
          continue;
        }
      } else {
        historyLogs = cardLogs.filter((log) => Number(log.rating) !== Rating.Manual);
      }

      const latestLog = historyLogs[historyLogs.length - 1];
      const latestReviewTime = requireDate(latestLog.reviewTime);
      const lastReviewAt = toDate(state.lastReviewAt);
      if (!lastReviewAt || latestReviewTime.getTime() !== lastReviewAt.getTime()) {
        report.history.latestReviewTimeMismatchCards++;
        report.cardsKeptOnFsrs6++;
        planFsrs6Update(state);
        continue;
      }

      if (manualLogs.length === 0 && historyLogs.length !== Number(state.reps)) {
        report.history.repsMismatchCards++;
        report.cardsKeptOnFsrs6++;
        planFsrs6Update(state);
        continue;
      }

      if (Number(historyLogs[0].state) !== State.New) {
        report.history.firstReviewStateNotNewCards++;
        report.cardsKeptOnFsrs6++;
        planFsrs6Update(state);
        continue;
      }

      const history = historyLogs.map((log) => ({
        rating: log.rating as number as Rating,
        reviewTime: new Date(log.reviewTime)
      }));

      // Replay the complete history with FSRS-7 without an FSRS-6 initialState.
      const { memoryState } = new Reschedule(scheduler).replay({ history });

      // Apply only the replayed memory state to the current card; scheduling
      // fields such as dueAt, counters and learning progress stay untouched.
      const existingCard = {
        cardId: state.cardId,
        dueAt: toDate(state.dueAt),
        lastReviewAt: toDate(state.lastReviewAt),
        stability: Number(state.stability),
        stabilityFast: state.stabilityFast === null ? null : Number(state.stabilityFast),
        difficulty: Number(state.difficulty),
        scheduledDays: Number(state.scheduledDays),
        learningStep: Number(state.learningStep),
        reps: Number(state.reps),
        lapses: Number(state.lapses),
        state: numericState as State,
        scheduleStatus: state.scheduleStatus
      };

      const card = schedulerDefinition.schema.card.parse({
        ...existingCard,
        stability: memoryState.stability,
        stabilityFast: memoryState.stabilityFast,
        difficulty: memoryState.difficulty
      });

      updates.push({
        id: state.id,
        stability: card.stability,
        stabilityFast: card.stabilityFast,
        difficulty: card.difficulty,
        modelVersion: FSRS7_MODEL_VERSION
      });
      report.history.completeLearnedCards++;
      report.learnedCardsMigratedToFsrs7++;
      report.cardsMigratedToFsrs7++;
    }

    report.plannedUpdates = updates.length;

    if (!dryRun && updates.length > 0) {
      await connection.beginTransaction();
      try {
        for (const update of updates) {
          if (update.modelVersion === FSRS7_MODEL_VERSION) {
            await connection.query(
              "UPDATE `CardSrsState` SET `stability` = ?, `stabilityFast` = ?, `difficulty` = ?, `modelVersion` = ? WHERE `id` = ?",
              [update.stability, update.stabilityFast, update.difficulty, update.modelVersion, update.id]
            );
          } else {
            await connection.query(
              "UPDATE `CardSrsState` SET `modelVersion` = ?, `stabilityFast` = NULL WHERE `id` = ?",
              [update.modelVersion, update.id]
            );
          }
        }

        await connection.commit();
        report.appliedUpdates = updates.length;
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    }

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
