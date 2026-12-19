---
sidebar_position: 8
---

# Review

Review is the spaced repetition feature of Scholarsome. Instead of studying a set from front to back, cards are scheduled over time: cards you struggle with come back more often, while cards you know well come back less often. This way, the cards that are close to being forgotten are the ones you practice, which is more efficient for memorizing large collections of cards over long periods of time.

A review can span every set at once, a single folder with all of its subfolders, or a single set.

## Starting a review

The "Review all cards" and "Review folder" entry points are located in the "Review" section of the home page.

**Review all cards** starts a review of every card across all of your sets.

**Review folder** opens a tree of all of your folders, including subfolders. Click the arrow next to a folder to expand or collapse its subfolders, and click a folder to select it. All subfolders of the selected folder are highlighted as well, since they are included in the review. Then click "Review" underneath the tree.

A folder review includes every set that is connected to the selected folder or to one of its subfolders. Sets that are not connected to any folder are only part of "Review all cards".

**Review set** is available inside a study set that you have created. Click the "Review" button next to "Flashcards" and "Quiz" to start a review of just the cards of that set. Since a review is personal, the button is only shown to the author of the set.

:::info
Folders are a way to organize sets. See [Folders](/usage/folders/creating-folders) for how to create them and connect sets to them.
:::

## Configuring a session

Once a review is started, the review screen shows how many cards are scheduled, sorted by state:

- **New** cards have never been rated and are due immediately
- **Learning** cards are in the short steps between their first ratings
- **Reviewing** cards have graduated and are scheduled for a later date
- **Relearning** cards were forgotten and are going through the steps again

Each box shows an info icon in its corner. Hovering over it explains what the state means.

Underneath, "Answer with" lets you choose whether the term or the definition is shown first. This is the same choice as when studying with [Flashcards](/usage/flashcards): if "Definition" is selected as the answer, the term is presented first, and vice versa.

If nothing is due, the screen states this, and the upcoming reviews section shows when cards are due next: within the next hour, the next 1 to 4 hours, 4 to 24 hours, or 24 to 72 hours.

## Reviewing cards

The currently shown card is flipped by clicking on it or by pressing the spacebar. After the flip, the card is rated with one of four buttons, or with the corresponding number keys:

- **Don't know (1)** - the card was not remembered and comes back soon
- **Took a while (2)** - the card was remembered, but with difficulty; it keeps its current learning step
- **Had to think (3)** - the card was remembered after a moment's thought; it moves to the next learning step or graduates
- **Knew instantly (4)** - the card was remembered immediately, without having to think; it skips the learning steps and graduates with the FSRS-7 interval

Cards rated as "Don't know" do not leave the session right away. They come back after another 4-12 cards, marked with a "Didn't know" note. Their position among the remaining cards is drawn at random, so that several mistakes do not return one after another. Since the card was already scheduled by its "Don't know" rating, it is not rated again: the note comes with a neutral "Continue" button that moves past the card, and it is not shown a third time within the session.

Cards rated as "Don't know" are also stored in [Previous mistakes](/usage/previous-mistakes), just like the "Don't know" button of progressive flashcards. Each card is only recorded once per session.

Ratings are applied immediately. Leaving a session in progress does not discard the ratings that were already made. The back arrow restarts the review with a freshly built queue, which now only contains the cards that are still due.

When all cards have been rated, a summary shows how many cards were rated with each option.

## How cards are scheduled

Every card has a due date and one of the four states listed above:

- Cards that have never been rated are new and due immediately, so newly created sets appear in the review right away.
- Rating a card schedules its next due date. Cards are scheduled with the FSRS-7 algorithm, which keeps a fast and a slow memory trace for each card. Cards rated "Had to think" and "Knew instantly" are scheduled further into the future than cards rated "Took a while", and cards rated "Don't know" return through the short learning and relearning steps.
- "Took a while" keeps the card on its current learning step and uses the scheduler's native step policy instead of advancing through the remaining steps.
- The intervals grow as cards are rated successfully over time, which is what keeps well-known cards away and struggling cards close.

The queue always contains every card that is due. It is not limited to a daily amount, so a review is as long as the number of due cards.

Every card also reports its own schedule and history: within a study set, the bar chart icon next to each card opens its review information. See [Review information](/usage/sets/review-information).

## Review cadence

The "Review" section of the settings page contains a "How often do you learn?" option, ranging from "Four times a day" to "Once per week". This setting determines the rhythm of the short learning and relearning steps: the steps cards move through between their first ratings, and again after being rated "Don't know". Under the native FSRS-7 learning-step policy, a card stays in Learning or Relearning only while its next interval is shorter than one day; once the wait reaches a day, the card graduates to Review. The setting decides how long a card waits in each step, how long it waits before graduating, and the timing of your reviews.

Here is what each option means, and what each of the four answers does with the cards. In the learning steps, "Don't know" repeats the first step, "Took a while" keeps the current step and uses the native step policy (the midpoint when two steps exist, or 1.5 times a single step), "Had to think" advances to the next step or graduates, and "Knew instantly" skips the learning steps and graduates with the FSRS-7 interval.

- **Four times a day** - you review about every six hours, and cards you are learning come back within the same day. Learning steps are 3 hours and 1 day.
  - **Don't know** - the card moves into the first learning step and is due again after 3 hours. Rating it "Don't know" again repeats the same wait.
  - **Took a while** - the card keeps its current learning step and is due after the midpoint between the 3-hour step and the next day, about 13.5 hours. Since that is under a day, it stays in Learning on that step; repeated "Took a while" ratings repeat the same wait instead of advancing to the next step.
  - **Had to think** - the card moves to the next learning step and graduates to Review, due the next day. From then on, its intervals grow as usual.
  - **Knew instantly** - the card skips the learning steps and graduates to Review with the FSRS-7 interval, typically longer than a learning step. From then on, its intervals grow as usual.
- **Two times a day** - you review about every twelve hours, and the same-day waits stretch accordingly. Learning steps are 6 hours and 1 day.
  - **Don't know** - the card moves into the first learning step and is due again after 6 hours. Rating it "Don't know" again repeats the same wait.
  - **Took a while** - the card keeps its current learning step and is due after the midpoint between the 6-hour step and the next day, about 15 hours. Since that is under a day, it stays in Learning on that step; repeated "Took a while" ratings repeat the same wait instead of advancing to the next step.
  - **Had to think** - the card moves to the next learning step and graduates to Review, due the next day. From then on, its intervals grow as usual.
  - **Knew instantly** - the card skips the learning steps and graduates to Review with the FSRS-7 interval, typically longer than a learning step. From then on, its intervals grow as usual.
- **Once per day** - you review every day. Learning steps are 23 hours and 1 day.
  - **Don't know** - the card moves into the first learning step and is due again after 23 hours, so it comes back in your next review. Rating it "Don't know" again repeats the same wait.
  - **Took a while** - the card keeps its current learning step and is due after the midpoint between the 23-hour step and the next day, about 23.5 hours. Since that is under a day, it stays in Learning on that step; repeated "Took a while" ratings repeat the same wait instead of advancing to the next step.
  - **Had to think** - the card graduates to Review and is due the next day. From then on, its intervals grow as usual.
  - **Knew instantly** - the card skips the learning steps and graduates to Review with the FSRS-7 interval, which is capped to the two-month maximum interval with this option. From then on, its intervals grow as usual.
- **Every two days** - you review every other day. Learning steps are 23 hours and 2 days.
  - **Don't know** - the card moves into the first learning step and is due again after 23 hours. Your next review is two days later, so it comes back then, still in the learning steps.
  - **Took a while** - the card keeps its current learning step and is due after the midpoint between the 23-hour step and two days, about a day and a half. Since that is at least a day, the card graduates to Review with that interval.
  - **Had to think** - the card graduates to Review and is due in two days. From then on, its intervals grow as usual.
  - **Knew instantly** - the card skips the learning steps and graduates to Review with the FSRS-7 interval, typically longer than the learning steps. From then on, its intervals grow as usual.
- **Every four days** - you review every four days. Learning steps are 23 hours and 4 days.
  - **Don't know** - the card moves into the first learning step and is due again after 23 hours. Your next review is four days later, so it comes back then, still in the learning steps.
  - **Took a while** - the card keeps its current learning step and is due after the midpoint between the 23-hour step and four days, about two and a half days. Since that is at least a day, the card graduates to Review with that interval.
  - **Had to think** - the card graduates to Review and is due in four days. From then on, its intervals grow as usual.
  - **Knew instantly** - the card skips the learning steps and graduates to Review with the FSRS-7 interval, typically longer than the learning steps. From then on, its intervals grow as usual.
- **Once per week** - you review once a week. Learning steps are 23 hours and 7 days.
  - **Don't know** - the card moves into the first learning step and is due again after 23 hours. Your next review is a week later, so it comes back then, still in the learning steps.
  - **Took a while** - the card keeps its current learning step and is due after the midpoint between the 23-hour step and a week, about four days. Since that is at least a day, the card graduates to Review with that interval.
  - **Had to think** - the card graduates to Review and is due in a week. From then on, its intervals grow as usual.
  - **Knew instantly** - the card skips the learning steps and graduates to Review with the FSRS-7 interval, typically longer than the learning steps. From then on, its intervals grow as usual.

When a card that has already graduated is rated "Don't know", it goes through a relearning step first: 3 hours with "Four times a day", 6 hours with "Two times a day" and 23 hours with the other options. While it relearns, "Don't know" repeats that step. "Had to think" ends the relearning and returns the card to Review, and "Knew instantly" does the same with a typically longer FSRS-7 interval. "Took a while" uses the native relearning policy: it stretches the wait to one and a half times the step, which keeps the card in Relearning with "Four times a day" (4.5 hours) and "Two times a day" (9 hours); with the options from "Once per day" on, this wait is at least a day, so the card graduates to Review right away.

The choice between the options from "Once per day" on is about how often you plan to sit down and review: it sets how long a card you know waits before it comes back first, and the waits of the learning and relearning steps.

The change applies immediately to cards that have not been studied yet. Cards that have already been studied keep their current due date until the next time they are reviewed.
