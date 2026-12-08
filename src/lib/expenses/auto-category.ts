import "server-only";

import type { StructuredDependencies } from "@/lib/ai";
import { getBucharestToday } from "@/lib/calendar";
import type { ExpenseCategory, ExpenseSubtype } from "@/lib/expenses/categories";
import { buildHistory, historySince, matchesMerchantRule, type MerchantHistory } from "@/lib/imports/ai/categories";
import { categoriseMerchants } from "@/lib/imports/ai/reader";
import { normaliseMerchant } from "@/lib/imports/duplicates";
import { statementAi } from "@/lib/imports/service";
import { log } from "@/lib/log";
import { getRepositories } from "@/lib/repositories";

/**
 * A category for an expense sent without one (the MCP `add_expense` from a phone automation), chosen
 * in the statement import's order (docs/statement-import-plan.md, "Where a row's category comes from"):
 *
 * 1. `rule`: the database's merchant rule, which its insert trigger applies whatever is sent;
 * 2. `history`: the category of the caller's most recent expense at the same merchant in the last
 *    12 months, worked out on the server and never sent anywhere;
 * 3. `ai`: the model, through the gate, only when the caller has turned AI on;
 * 4. `default`: Other, when none of those can say.
 *
 * It never throws: a history or model failure falls through to the next step, so the expense is
 * always saved.
 */

export type CategorySource = "rule" | "history" | "ai" | "default";

export type ChosenCategory = {
  category: ExpenseCategory;
  subtype: ExpenseSubtype | null;
  source: CategorySource;
};

/** How long the model may take before the expense is saved as Other. */
export const MODEL_TIMEOUT_MS = 15_000;

const OTHER: ChosenCategory = { category: "other", subtype: null, source: "default" };

export type AutoCategoryDependencies = {
  /** Passed to `structured` (`@/lib/ai`) for the model call. */
  ai?: StructuredDependencies;
};

export async function chooseExpenseCategory(
  userId: string,
  description: string,
  dependencies: AutoCategoryDependencies = {},
): Promise<ChosenCategory> {
  // The trigger sets category and subtype for these; `car` only satisfies the schema until it does.
  if (matchesMerchantRule(description)) return { category: "car", subtype: null, source: "rule" };

  const merchant = normaliseMerchant(description);
  if (merchant !== "") {
    const known = (await loadHistory(userId)).get(merchant);
    if (known) return { ...known, source: "history" };
  }

  // Present only when the caller has turned AI on; the gate's budgets are checked again per call.
  const ai = await statementAi(userId, dependencies.ai).catch(() => null);
  if (!ai) return OTHER;
  try {
    // A phone automation waits on this answer, so the model gets far less than an import's 90 s.
    const quick = { ...ai, call: <T,>(request: Parameters<typeof ai.call<T>>[0]) => ai.call<T>({ ...request, timeoutMs: MODEL_TIMEOUT_MS }) };
    const result = await categoriseMerchants(quick, [description]);
    if (result.status === "ok") {
      const [answer] = result.classifications;
      return { category: answer.category, subtype: answer.subtype, source: "ai" };
    }
    log.info("expense_category_unavailable", { reason: result.reason });
  } catch (error) {
    log.warn("expense_category_failed", { error: error instanceof Error ? error.name : "unknown" });
  }
  return OTHER;
}

/** The caller's own recent categories by merchant: read on the server, never sent, so AI needn't be on. */
async function loadHistory(userId: string): Promise<MerchantHistory> {
  try {
    return buildHistory(await getRepositories().expenses.recentCategoriesByMerchant(userId, historySince(getBucharestToday())));
  } catch {
    // The history is a convenience: without it the model, or Other, still answers.
    return new Map();
  }
}
