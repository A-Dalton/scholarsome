import { SrsRating } from "@scholarsome/shared";
import { SrsReviewComponent } from "./srs-review.component";

type RatingAction = {
  label?: string;
  variant: string;
  key?: string;
  ariaLabel?: string;
  disabled?: boolean;
  action: () => void;
};

type TestableSrsReviewComponent = {
  getRatingActions: () => RatingAction[];
  keyboardRatingEvent: (event: KeyboardEvent) => void;
  rate: (rating: SrsRating) => Promise<void>;
  completeReinsertedCard: () => void;
  answer: { set: (value: "term" | "definition" | undefined) => void };
  cards: { set: (value: unknown[]) => void };
  easyCount: () => number;
  goodCount: () => number;
  hardCount: () => number;
  againCount: () => number;
  completed: () => boolean;
  controls?: { flashAction: (index: number) => void };
  ratedCardIds: Set<string>;
};

function createComponent(srsService = { rate: jest.fn() }): TestableSrsReviewComponent {
  const component = new SrsReviewComponent(
    { snapshot: { paramMap: { get: () => null } } } as any,
    { navigate: jest.fn() } as any,
    srsService as any,
    {} as any,
    {} as any,
    { createMistake: jest.fn().mockResolvedValue(undefined) } as any,
    { setTitle: jest.fn() } as any,
    {} as any
  );

  return component as unknown as TestableSrsReviewComponent;
}

describe("SrsReviewComponent", () => {
  it("exposes four rating buttons including Had to think and Knew instantly", () => {
    const component = createComponent();
    const actions = component.getRatingActions();

    expect(actions).toHaveLength(4);
    expect(actions.map((action) => ({
      label: action.label,
      variant: action.variant,
      key: action.key,
      ariaLabel: action.ariaLabel,
      disabled: action.disabled
    }))).toEqual([
      {
        label: "Don't know",
        variant: "btn-outline-danger",
        key: "1",
        ariaLabel: "Don't know (press 1)",
        disabled: false
      },
      {
        label: "Took a while",
        variant: "btn-outline-orange",
        key: "2",
        ariaLabel: "Took a while (press 2)",
        disabled: false
      },
      {
        label: "Had to think",
        variant: "btn-outline-warning",
        key: "3",
        ariaLabel: "Had to think (press 3)",
        disabled: false
      },
      {
        label: "Knew instantly",
        variant: "btn-outline-success",
        key: "4",
        ariaLabel: "Knew instantly (press 4)",
        disabled: false
      }
    ]);

    const rateSpy = jest.spyOn(component, "rate").mockResolvedValue(undefined);
    actions[3].action();
    expect(rateSpy).toHaveBeenCalledWith(SrsRating.Easy);
  });

  it("maps the number keys 1-4 to the four ratings and flashes the matching button", () => {
    const component = createComponent();
    component.answer.set("term");
    const controls = { flashAction: jest.fn() };
    component.controls = controls;
    const rateSpy = jest.spyOn(component, "rate").mockResolvedValue(undefined);

    const shortcuts: [string, SrsRating, number][] = [
      ["1", SrsRating.Again, 0],
      ["2", SrsRating.Hard, 1],
      ["3", SrsRating.Good, 2],
      ["4", SrsRating.Easy, 3]
    ];

    for (const [key, rating, buttonIndex] of shortcuts) {
      rateSpy.mockClear();
      controls.flashAction.mockClear();

      component.keyboardRatingEvent({ key } as KeyboardEvent);

      expect(rateSpy).toHaveBeenCalledWith(rating);
      expect(controls.flashAction).toHaveBeenCalledWith(buttonIndex);
    }
  });

  it("moves past a reinserted card when shortcut 4 is pressed without rating it again", () => {
    const component = createComponent();
    component.answer.set("term");
    component.cards.set([{ card: { id: "card-1" }, srs: {} }]);
    component.ratedCardIds.add("card-1");
    const controls = { flashAction: jest.fn() };
    component.controls = controls;
    const rateSpy = jest.spyOn(component, "rate").mockResolvedValue(undefined);
    const completeSpy = jest.spyOn(component, "completeReinsertedCard").mockImplementation(() => {
      /* no-op */
    });

    component.keyboardRatingEvent({ key: "4" } as KeyboardEvent);

    expect(controls.flashAction).toHaveBeenCalledWith(0);
    expect(completeSpy).toHaveBeenCalled();
    expect(rateSpy).not.toHaveBeenCalled();
  });

  it("counts Knew instantly separately from Had to think", async () => {
    const fakeSrs = {
      dueAt: "2026-10-02T00:00:00.000Z",
      stability: 1,
      stabilityFast: 1,
      difficulty: 5,
      scheduledDays: 1,
      learningStep: 0,
      reps: 1,
      lapses: 0,
      state: 2,
      scheduleStatus: "review",
      lastReviewAt: "2026-10-01T00:00:00.000Z",
      modelVersion: "FSRS-7"
    };
    const srsService = {
      rate: jest.fn().mockResolvedValue({
        cardId: "card-1",
        rating: SrsRating.Easy,
        srs: fakeSrs
      })
    };
    const component = createComponent(srsService);
    component.cards.set([{ card: { id: "card-1" }, srs: {} }]);

    await component.rate(SrsRating.Easy);

    expect(component.easyCount()).toBe(1);
    expect(component.goodCount()).toBe(0);

    const goodComponent = createComponent(srsService);
    goodComponent.cards.set([{ card: { id: "card-1" }, srs: {} }]);

    await goodComponent.rate(SrsRating.Good);

    expect(goodComponent.goodCount()).toBe(1);
    expect(goodComponent.easyCount()).toBe(0);
  });
});
