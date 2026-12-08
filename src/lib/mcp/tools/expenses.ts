import { z } from "zod";

import { DomainError } from "@/lib/errors";
import { normalizeAmountInput } from "@/lib/mcp/amount-text";
import { createExpense, getDashboardData, getMonthlyLedger, updateExpense } from "@/lib/expenses/service";
import { CREATE, defineTool, DELETE, READ, UPDATE } from "@/lib/mcp/define-tool";
import { parseAnalyticsFilters } from "@/lib/expenses/url-state";
import { getRepositories } from "@/lib/repositories";
import {
  ANALYTICS_PERIODS,
  getBucharestMonth,
  getBucharestToday,
  isValidDate,
  isValidMonth,
} from "@/lib/calendar";
import { expenseAmountInput, expensePatchSchema, expenseSchema, hasExpenseChange } from "@/lib/validation/expense";
import { idSchema } from "@/lib/validation/primitives";

const fields = expenseSchema.shape;
const idInput = z.object({ id: idSchema() });

const spendingSummarySchema = z.object({
  period: z.enum(ANALYTICS_PERIODS).default("3m"),
  granularity: z.enum(["month", "day"]).default("month"),
  date: z.string().optional().describe("custom only: YYYY-MM for month, YYYY-MM-DD for day"),
}).superRefine((value, context) => {
  if (value.period !== "custom" || value.date === undefined) return;
  const valid = value.granularity === "day" ? isValidDate(value.date) : isValidMonth(value.date);
  if (!valid) context.addIssue({ code: "custom", path: ["date"], message: "Use YYYY-MM for months or YYYY-MM-DD for days." });
});

/** The currency an amount's text named ("59,41 RON"), set by `normalizeAmountInput`; checked in `run`. */
const amountCurrency = z.string().optional();

const addExpenseSchema = z.preprocess(
  (value) => {
    const input = normalizeAmountInput(value);
    return input && typeof input === "object" && !("expenseDate" in input && input.expenseDate !== undefined)
      ? { ...input, expenseDate: getBucharestToday() }
      : input;
  },
  expenseSchema.safeExtend({ amountCurrency }),
);

// The REST patch's own schema plus the id, so both transports check a change the same way.
const updateExpenseFields = expensePatchSchema.safeExtend({ id: idSchema(), amountCurrency });
const updateExpenseSchema = z.preprocess(
  normalizeAmountInput,
  updateExpenseFields.refine(hasExpenseChange, "Provide at least one change."),
);

const AMOUNT_DESCRIPTION = 'A positive amount in the account currency, at most two decimal places, like 12.50. Text like "59,41 RON" is read as 59.41 when RON is the account currency.';

/** Refuses an amount whose text named another currency than the account's: it is never converted. */
async function checkAmountCurrency(userId: string, currency: string | undefined) {
  if (!currency) return;
  const accountCurrency = await getRepositories().account.getCurrency(userId);
  if (currency === accountCurrency) return;
  const message = `The amount is in ${currency}, but this account records ${accountCurrency}. Convert it first.`;
  throw new DomainError(message, 422, { amount: [message] });
}

export const expenseTools = [
  defineTool({
    name: "list_expenses",
    title: "List expenses",
    description: "Expenses for one month (default: current month) with total, count and average.",
    schema: z.object({ month: z.string().refine(isValidMonth, "Use YYYY-MM.").optional() }),
    annotations: READ,
    module: "expenses",
    run: ({ month = getBucharestMonth() }, { userId }) => getMonthlyLedger(userId, month),
  }),
  defineTool({
    name: "get_spending_summary",
    title: "Get spending summary",
    description: "Current-month totals and recent expenses, plus category and monthly totals for a period.",
    schema: spendingSummarySchema,
    shape: spendingSummarySchema.shape,
    annotations: READ,
    module: "expenses",
    run: ({ period, granularity, date }, { userId }) => getDashboardData(
      userId,
      parseAnalyticsFilters(new URLSearchParams({ period, granularity, ...(date && { date }) })),
    ),
  }),
  defineTool({
    name: "add_expense",
    title: "Add expense",
    description: "Record an expense. expenseDate defaults to today; subtype must belong to the category.",
    schema: addExpenseSchema,
    shape: { ...fields, amount: expenseAmountInput.describe(AMOUNT_DESCRIPTION), expenseDate: fields.expenseDate.optional() },
    annotations: CREATE,
    module: "expenses",
    run: async ({ amountCurrency: currency, ...input }, { userId }) => {
      await checkAmountCurrency(userId, currency);
      return { expense: await createExpense(userId, input) };
    },
  }),
  defineTool({
    name: "update_expense",
    title: "Update expense",
    description: "Change fields of an expense. Changing the category clears a subtype that no longer fits.",
    schema: updateExpenseSchema,
    shape: { ...expensePatchSchema.shape, id: idSchema(), amount: expenseAmountInput.describe(AMOUNT_DESCRIPTION).optional() },
    annotations: UPDATE,
    module: "expenses",
    notFound: "Expense not found.",
    run: async ({ id, amountCurrency: currency, ...patch }, { userId }) => {
      await checkAmountCurrency(userId, currency);
      const expense = await updateExpense(userId, id, patch);
      return expense && { expense };
    },
  }),
  defineTool({
    name: "delete_expense",
    title: "Delete expense",
    description: "Permanently delete an expense.",
    schema: idInput,
    annotations: DELETE,
    module: "expenses",
    notFound: "Expense not found.",
    run: async ({ id }, { userId }) => (await getRepositories().expenses.delete(userId, id)) && { deleted: true, id },
  }),
];
