// Run: node scripts/check_today.mjs   (Node 22.18+ reads the .ts file directly)
import assert from "node:assert/strict";
import { daysAway, homeMessage, masteryText, rememberedFor } from "../src/lib/today.ts";

const now = Date.parse("2026-12-14T10:00:00Z");
const away = (lastReviewedAt, anyLessonViewed = false, currentStreak = 0) =>
  daysAway({ lastReviewedAt, anyLessonViewed, currentStreak }, now);

assert.equal(away([null, null]), null);
assert.equal(away([null], true), 0);
assert.equal(away(["2026-12-01T10:00:00Z", null, "2026-12-04T10:00:00Z"]), 10);
assert.equal(away(["2026-12-01T10:00:00Z"], true, 2), 0);

assert.equal(homeMessage({ away: 10, due: 26 }).welcomeBack, true);
assert.match(homeMessage({ away: 10, due: 26 }).text, /5 topics/);
assert.doesNotMatch(homeMessage({ away: 10, due: 26 }).text, /26/);
assert.match(homeMessage({ away: 0, due: 1 }).text, /1 topic /);
assert.equal(homeMessage({ away: 2, due: 3 }).welcomeBack, false);
assert.match(homeMessage({ away: null, due: 0 }).text, /one short lesson/);

assert.equal(masteryText(0.15, null), "Not started");
assert.equal(masteryText(0.15, null, true), "Lesson read");
assert.equal(masteryText(0.15, "2026-12-01T10:00:00Z"), "15%");
assert.equal(rememberedFor(0.5), "Less than a day");
assert.equal(rememberedFor(1), "About 1 day");
assert.equal(rememberedFor(3.4), "About 3 days");
console.log("today.ts checks passed");
