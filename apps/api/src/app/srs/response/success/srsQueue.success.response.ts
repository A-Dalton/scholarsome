import { ApiProperty } from "@nestjs/swagger";

export class SrsCardStateEntity {
  @ApiProperty({
    description: "ISO 8601 encoded time for when the card is scheduled to be reviewed next",
    example: "1970-01-01T00:00:00.000Z"
  })
    dueAt: string;

  @ApiProperty({
    description: "Stability of the card within the SRS",
    example: 0
  })
    stability: number;

  @ApiProperty({
    description: "Fast trace stability of the card within the SRS (FSRS-7), or null for FSRS-6 cards",
    example: 0,
    nullable: true
  })
    stabilityFast: number | null;

  @ApiProperty({
    description: "Difficulty of the card within the SRS",
    example: 0
  })
    difficulty: number;

  @ApiProperty({
    description: "Amount of days the card was scheduled into the future",
    example: 0
  })
    scheduledDays: number;

  @ApiProperty({
    description: "Current (re)learning step of the card",
    example: 0
  })
    learningStep: number;

  @ApiProperty({
    description: "Amount of times the card has been reviewed",
    example: 0
  })
    reps: number;

  @ApiProperty({
    description: "Amount of times the card has been forgotten",
    example: 0
  })
    lapses: number;

  @ApiProperty({
    description: "State of the card (0 = New, 1 = Learning, 2 = Review, 3 = Relearning)",
    example: 0
  })
    state: number;

  @ApiProperty({
    description: "ISO 8601 encoded time of the last review, or null",
    example: "1970-01-01T00:00:00.000Z",
    nullable: true
  })
    lastReviewAt: string | null;

  @ApiProperty({
    description: "Schedule status of the card (new, learning, review)",
    example: "review"
  })
    scheduleStatus: string;

  @ApiProperty({
    description: "Model version of the SRS state (FSRS-6 or FSRS-7)",
    example: "FSRS-7"
  })
    modelVersion: string;
}

export class SrsCardEntity {
  @ApiProperty({
    description: "The card as stored in the database",
    type: Object
  })
    card: object;

  @ApiProperty({
    description: "The SRS state of the card",
    type: SrsCardStateEntity
  })
    srs: SrsCardStateEntity;
}

export class SrsUpcomingBucketsEntity {
  @ApiProperty({
    description: "Amount of cards that are not yet due and scheduled within the next hour",
    example: 0
  })
    upcomingWithin1Hour: number;

  @ApiProperty({
    description: "Amount of cards that are not yet due and scheduled between 1 and 4 hours from now",
    example: 0
  })
    upcomingWithin4Hours: number;

  @ApiProperty({
    description: "Amount of cards that are not yet due and scheduled between 4 and 24 hours from now",
    example: 0
  })
    upcomingWithin24Hours: number;

  @ApiProperty({
    description: "Amount of cards that are not yet due and scheduled between 24 and 72 hours from now",
    example: 0
  })
    upcomingWithin72Hours: number;
}

export class SrsQueueDataEntity {
  @ApiProperty({
    description: "The cards scheduled for review",
    type: [SrsCardEntity]
  })
    cards: SrsCardEntity[];

  @ApiProperty({
    description: "Amount of cards that are not yet due, bucketed by how far their due date is in the future",
    type: SrsUpcomingBucketsEntity
  })
    upcomingBuckets: SrsUpcomingBucketsEntity;
}

export class SrsQueueSuccessResponse {
  @ApiProperty({
    description: "Denotes whether the request was successful or not",
    example: "success"
  })
    status: string;

  @ApiProperty({
    description: "Response data",
    type: SrsQueueDataEntity
  })
    data: SrsQueueDataEntity;
}
