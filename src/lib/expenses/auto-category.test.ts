import { beforeEach, describe, expect, it, vi } from "vitest";

const lines = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/log", async (importOriginal) => (await import("@/test/log-lines")).memoryLogModule(await importOriginal(), lines));
vi.mock("@/lib/repositories", () => import("@/test/fakes/repositories"));

import type { StructuredDependencies } from "@/lib/ai";
import type { PricingTable } from "@/lib/ai/pricing";
import { FakeProvider } from "@/lib/ai/providers/fake";
import { getBucharestToday } from "@/lib/calendar";
import { chooseExpenseCategory, MODEL_TIMEOUT_MS } from "@/lib/expenses/auto-category";
import { anExpense } from "@/test/builders";
import { resetFakeRepositories, type FakeRepositories } from "@/test/fakes/repositories";

const USER = "10000000-0000-4000-8000-000000000171";
const PRICING: PricingTable = {
  fake: {
    "fake-model": { inputPerMillionMicros: 1_000_000, cachedInputPerMillionMicros: 100_000, outputPerMillionMicros: 10_000_000, standardInputTokens: 50_000 },
  },
};

let repositories: FakeRepositories;
let provider: FakeProvider;

function dependencies(): { ai: StructuredDependencies } {
  return {
    ai: {
      provider,
      pricing: PRICING,
      env: { AI_MODEL_STATEMENTS: "fake-model" },
      gate: {
        repository: repositories.aiGate,
        limits: { familyMonthlyMicros: 3_000_000, globalMonthlyMicros: 10_000_000 },
        now: () => new Date(),
        adminUserIds: [],
        log: () => undefined,
      },
      log: () => undefined,
    },
  };
}

/** An expense of the user's at `description`, dated today so it is inside the history's year. */
function spent(description: string, category: "car" | "groceries", subtype: "car_fuel" | "car_repairs" | null = null) {
  const expenses = repositories.expenses.expenses.get(USER) ?? [];
  expenses.push(anExpense({ id: `expense-${expenses.length}`, description, category, subtype, expenseDate: getBucharestToday() }));
  repositories.expenses.expenses.set(USER, expenses);
}

beforeEach(() => {
  lines.length = 0;
  repositories = resetFakeRepositories();
  provider = new FakeProvider();
  repositories.aiGate.setUser(USER, { optedIn: true });
});

describe("chooseExpenseCategory", () => {
  it("leaves a merchant the database rule knows to its trigger, without reading history or asking the model", async () => {
    const spy = vi.spyOn(repositories.expenses, "recentCategoriesByMerchant");

    expect(await chooseExpenseCategory(USER, "OMV", dependencies())).toEqual({ category: "car", subtype: null, source: "rule" });
    expect(spy).not.toHaveBeenCalled();
    expect(provider.requests).toHaveLength(0);
  });

  it("takes the category and subtype of the latest expense at the same merchant, without asking the model", async () => {
    spent("Service Auto Popescu SRL", "car", "car_repairs");

    expect(await chooseExpenseCategory(USER, "SERVICE AUTO POPESCU SRL", dependencies()))
      .toEqual({ category: "car", subtype: "car_repairs", source: "history" });
    expect(provider.requests).toHaveLength(0);
  });

  it("uses the history even when AI is off", async () => {
    repositories.aiGate.setUser(USER, { optedIn: false });
    spent("Lidl", "groceries");

    expect(await chooseExpenseCategory(USER, "Lidl", dependencies())).toEqual({ category: "groceries", subtype: null, source: "history" });
  });

  it("asks the model for a merchant nobody knows, sending only the description", async () => {
    provider.willReturn({ k: [{ c: "car", s: "car_fuel" }] });

    expect(await chooseExpenseCategory(USER, "Rompetrol 112", dependencies())).toEqual({ category: "car", subtype: "car_fuel", source: "ai" });
    expect(provider.requests).toHaveLength(1);
    expect(provider.requests[0].input).toBe("Rompetrol 112");
    expect(provider.requests[0].timeoutMs).toBe(MODEL_TIMEOUT_MS);
  });

  it("drops a subtype the model gives to the wrong category", async () => {
    provider.willReturn({ k: [{ c: "groceries", s: "car_fuel" }] });

    expect(await chooseExpenseCategory(USER, "Mega Image", dependencies())).toEqual({ category: "groceries", subtype: null, source: "ai" });
  });

  it("answers Other without a model call when AI is off", async () => {
    repositories.aiGate.setUser(USER, { optedIn: false });

    expect(await chooseExpenseCategory(USER, "Rompetrol 112", dependencies())).toEqual({ category: "other", subtype: null, source: "default" });
    expect(provider.requests).toHaveLength(0);
  });

  it("answers Other when the model fails", async () => {
    provider.willFail("provider_error");

    expect(await chooseExpenseCategory(USER, "Rompetrol 112", dependencies())).toEqual({ category: "other", subtype: null, source: "default" });
  });

  it("still asks the model when the history can't be read", async () => {
    vi.spyOn(repositories.expenses, "recentCategoriesByMerchant").mockRejectedValue(new Error("down"));
    provider.willReturn({ k: [{ c: "groceries", s: null }] });

    expect(await chooseExpenseCategory(USER, "Lidl", dependencies())).toEqual({ category: "groceries", subtype: null, source: "ai" });
  });
});
