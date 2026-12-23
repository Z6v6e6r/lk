import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync(
  new URL("../nodered_games_nodes/fn_autojoin_apply.js", import.meta.url),
  "utf8",
);
const runAutojoin = (msg) => new Function("msg", source)(msg);
const LYUBERTSY_STUDIO_ID = "0ee051b1-53e2-443f-941c-9168e7b22245";

const message = (communityName) => ({
  _gameCommunityAutoJoin: {
    game: { id: "game-lyubertsy" },
    member: { id: "member-1", name: "Test Player", phone: "+79990000001" },
    station: { studioId: LYUBERTSY_STUDIO_ID, studioName: "Люберцы" },
  },
  payload: [{
    id: "community-lyubertsy",
    name: communityName,
    members: [],
    pendingMembers: [],
    bannedMembers: [],
  }],
});

test("autojoin matches a Lyubertsy community by station alias", () => {
  for (const communityName of ["Люберцы", "Хаб Люберцы", "Люберцы | Падел Хаб"]) {
    const output = runAutojoin(message(communityName));
    assert.equal(output.at(-1).payload.reason, "AUTOJOIN_APPLIED", communityName);
    assert.equal(output.at(-1).payload.communityId, "community-lyubertsy", communityName);
  }
});

test("autojoin does not use the Lyubertsy alias for a foreign community", () => {
  const output = runAutojoin(message("Сколково"));
  assert.equal(output.at(-1).payload.reason, "AUTOJOIN_COMMUNITY_NOT_FOUND");
});
