import assert from "node:assert/strict";
import test from "node:test";
import { resolveManagedGameLevelBaseUrl } from "../../src/utils/gameLevelDelivery.ts";

const primary = "https://games.example.invalid/seliger";

test("managed game admission is bound to the selected HTTPS writer", () => {
  assert.equal(resolveManagedGameLevelBaseUrl(primary + "/", primary, true), primary);
  assert.equal(
    resolveManagedGameLevelBaseUrl(primary, "https://games.example.invalid", true),
    "https://games.example.invalid",
  );
  assert.equal(resolveManagedGameLevelBaseUrl(primary, primary, false), null);
  assert.equal(resolveManagedGameLevelBaseUrl(primary, "https://other.example.invalid/seliger", true), null);
  assert.equal(resolveManagedGameLevelBaseUrl(primary, "https://games.example.invalid/other", true), null);
});

test("insecure and ambiguous managed origins are unusable", () => {
  const withCredentials = new URL(primary);
  withCredentials.username = "user";
  withCredentials.password = "pass";
  for (const url of [
    "",
    "/seliger",
    "http://127.0.0.1:1880",
    withCredentials.href,
    primary + "?fallback=1",
    primary + "#other",
  ]) {
    assert.equal(resolveManagedGameLevelBaseUrl(url, url, true), null);
  }
});
