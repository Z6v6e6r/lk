import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

function source(path: string): string {
  return fs.readFileSync(path, "utf8");
}

function assertContains(file: string, markers: string[]) {
  const text = source(file);
  for (const marker of markers) {
    assert.ok(text.includes(marker), `${file} must keep the existing handler/anchor: ${marker}`);
  }
}

test("CREATE adapter still targets the existing GamesPage dispatch handlers", () => {
  assertContains("src/components/games/GamesPage.tsx", [
    "handleCreateSubmit",
    "handleSplitGamePay",
    "handleMasterServicePay",
    "splitSubscriptionPaymentOptions",
  ]);
});

test("JOIN adapter still targets the existing split-join and leave handlers", () => {
  assertContains("src/components/games/GamesPage.tsx", [
    "handleSplitJoinCurrentUserFromDetails",
    "handleLeaveCurrentUserFromDetails",
    "handleSplitGamePay",
  ]);
});

test("GROUP adapter still targets the existing registration handler and lists", () => {
  assertContains("src/components/group-schedule/GroupSchedulePage.tsx", [
    "completeRegistration",
    "ownedSubscriptions",
    "ownedOneTimes",
    "purchasableProducts",
  ]);
});

test("TOURNAMENT adapter still targets the existing Viva registration handler", () => {
  assertContains("src/components/tournament-signup/TournamentSignupPage.tsx", [
    "completeVivaRegistration",
    "purchasableSubscriptionProducts",
    "clientSubscriptions",
  ]);
});