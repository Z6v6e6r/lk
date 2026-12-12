import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import assert from "node:assert/strict";
import {
  getPendingSplitRosterPaymentConfirmation,
  removePendingSplitRosterPaymentConfirmation,
  savePendingSplitRosterPaymentConfirmation,
} from "../../src/utils/splitRosterPaymentConfirmation.ts";

function installStorageMock() {
  const storage = new Map<string, string>();
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: new URL("https://lk.example.invalid"),
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    },
  });
  return {
    restore() {
      if (previousWindow === undefined) {
        delete (globalThis as typeof globalThis & { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, "window", {
          configurable: true,
          value: previousWindow,
        });
      }
    },
  };
}

test("split payment confirmation survives a payment redirect and can be consumed", () => {
  const mock = installStorageMock();
  try {
    const createdAt = new Date().toISOString();
    assert.equal(savePendingSplitRosterPaymentConfirmation({
      gameId: "pay_game",
      paymentRef: " payment-ref-1 ",
      reservationId: "238df6f5-fec4-44dd-ad8c-39e98ade8366",
      operationType: "TRANSACTION",
      operationId: "transaction-1",
      bookingId: "booking-1",
      clientId: "client-1",
      createdAt,
    }), true);

    assert.deepEqual(getPendingSplitRosterPaymentConfirmation("payment-ref-1"), {
      gameId: "pay_game",
      paymentRef: "payment-ref-1",
      reservationId: "238df6f5-fec4-44dd-ad8c-39e98ade8366",
      operationType: "TRANSACTION",
      operationId: "transaction-1",
      bookingId: "booking-1",
      clientId: "client-1",
      createdAt,
    });

    removePendingSplitRosterPaymentConfirmation("payment-ref-1");
    assert.equal(getPendingSplitRosterPaymentConfirmation("payment-ref-1"), null);
  } finally {
    mock.restore();
  }
});

test("split payment confirmation drops stale redirect state", () => {
  const mock = installStorageMock();
  try {
    savePendingSplitRosterPaymentConfirmation({
      gameId: "pay_game",
      paymentRef: "payment-ref-expired",
      reservationId: "238df6f5-fec4-44dd-ad8c-39e98ade8366",
      operationType: "SUBSCRIPTION_BOOKING",
      operationId: "booking-expired",
      bookingId: "booking-expired",
      clientId: "client-1",
      createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    });

    assert.equal(getPendingSplitRosterPaymentConfirmation("payment-ref-expired"), null);
  } finally {
    mock.restore();
  }
});

test("split payment confirmation fails closed when browser storage is blocked", () => {
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("blocked");
        },
      },
    },
  });
  try {
    assert.equal(savePendingSplitRosterPaymentConfirmation({
      gameId: "pay_game",
      paymentRef: "payment-ref-blocked",
      reservationId: "238df6f5-fec4-44dd-ad8c-39e98ade8366",
      operationType: "TRANSACTION",
      operationId: "transaction-blocked",
      bookingId: "booking-blocked",
      clientId: "client-1",
      createdAt: new Date().toISOString(),
    }), false);
  } finally {
    if (previousWindow === undefined) {
      delete (globalThis as typeof globalThis & { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: previousWindow,
      });
    }
  }
});

test("managed HOLD and legacy callback retain the same original without handing it to the generic queue", () => {
  const mock = installStorageMock();
  const source = readFileSync(new URL("../../src/utils/splitRosterPaymentConfirmation.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const load = (managed: boolean) => {
    const exports = {};
    new Function("exports", "require", outputText)(exports, () => ({
      LEGACY_ROSTER_BRIDGE_ENABLED: true, MANAGED_GAME_LEVEL_ENABLED: managed,
    }));
    return exports as typeof import("../../src/utils/splitRosterPaymentConfirmation.ts");
  };
  try {
    const legacy = load(false);
    const managed = load(true);
    const original = {
      gameId: "game", paymentRef: "original", reservationId: "reservation",
      operationType: "TRANSACTION" as const, operationId: "transaction", bookingId: "booking",
      clientId: "actor", createdAt: new Date().toISOString(), idempotencyKey: "original-request-key",
    };
    assert.equal(legacy.savePendingSplitRosterPaymentConfirmation(original), true);
    assert.equal(managed.savePendingSplitRosterPaymentConfirmation({ ...original, bookingId: "other" }), false);
    assert.deepEqual(legacy.getPendingSplitRosterPaymentConfirmation("original"), original);
    assert.deepEqual(managed.getPendingSplitRosterPaymentConfirmation("original"), original);
    const oldReturn = new URLSearchParams("phPaymentRef=original");
    assert.equal(legacy.isRosterPaymentReturn(oldReturn), true);
    assert.equal(legacy.shouldHoldSplitRosterPaymentReturn(oldReturn), false);
    assert.equal(managed.shouldHoldSplitRosterPaymentReturn(oldReturn), true);
    for (const profile of [legacy, managed]) {
      assert.equal(profile.shouldHoldSplitRosterPaymentRef("original"), true);
      assert.equal(profile.shouldHoldSplitRosterPaymentRef("unrelated"), false);
      assert.equal(profile.shouldHoldSplitRosterPaymentReturn(new URLSearchParams("phSplitRosterPaymentRef=original")), true);
      assert.equal(profile.shouldHoldSplitRosterPaymentReturn(new URLSearchParams("phPaymentRef=unrelated")), false);
    }
  } finally {
    mock.restore();
  }
});
