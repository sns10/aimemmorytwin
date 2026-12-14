/** Wording and limits for "today's 10 minutes" on the home page. */

/** Questions in one review sitting: 1–2 minutes each, so it fits in 10 minutes. */
export const REVIEW_BATCH = 5;

/** Whole days since the learner last answered or opened anything; null = never started. */
export function daysAway(
  i: { lastReviewedAt: (string | null)[]; anyLessonViewed: boolean; currentStreak: number },
  now: number = Date.now(),
): number | null {
  if (i.currentStreak > 0) return 0;
  const times = i.lastReviewedAt.filter((t) => t !== null).map((t) => new Date(t).getTime());
  if (times.length === 0) return i.anyLessonViewed ? 0 : null;
  return Math.max(0, Math.floor((now - Math.max(...times)) / 86_400_000));
}

export function homeMessage(i: { away: number | null; due: number }): {
  welcomeBack: boolean;
  text: string;
} {
  if (i.away === null) {
    return { welcomeBack: false, text: "Start with one short lesson. That is enough for today." };
  }
  const n = Math.min(i.due, REVIEW_BATCH);
  const topics = n === 1 ? "1 topic" : `${n} topics`;
  if (i.away >= 3) {
    return {
      welcomeBack: true,
      text:
        n > 0
          ? `Good to see you again. A few minutes will freshen up ${topics} you already learned.`
          : "Good to see you again. Carry on from where you stopped.",
    };
  }
  return {
    welcomeBack: false,
    text:
      n > 0
        ? `A short review will keep ${topics} fresh in your memory.`
        : "Everything you have studied is still fresh. Ready for the next step?",
  };
}

/** Untouched topics only hold the model's starting guess, so don't show it as a score. */
export function masteryText(
  mastery: number,
  lastReviewedAt: string | null,
  lessonViewed = false,
): string {
  if (lastReviewedAt) return `${Math.round(mastery * 100)}%`;
  return lessonViewed ? "Lesson read" : "Not started";
}

/** Memory stability (in days) in plain words. */
export function rememberedFor(stabilityDays: number): string {
  if (stabilityDays < 0.95) return "Less than a day";
  const d = Math.round(stabilityDays);
  return `About ${d} day${d === 1 ? "" : "s"}`;
}
