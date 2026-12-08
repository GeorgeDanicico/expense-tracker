/**
 * Amount text as phone automations send it (an iOS Shortcut on a Romanian locale sends "59,41 RON"),
 * split into a plain decimal and the currency it names. Only the MCP tools take this: the app's own
 * forms send plain decimals.
 *
 * The rules never guess a different amount: a lone comma is a decimal comma ("59,41"), and when both
 * separators appear the last one is the decimal ("1.234,56", "1,234.56"). An ambiguous "1,234" reads as
 * 1.234, which the amount schema then refuses for its three decimals, rather than as 1234.
 */

const CURRENCY_ALIASES: Record<string, string> = { LEI: "RON", LEU: "RON" };
const AMOUNT_TEXT = /^(?:([A-Za-z]{3,4})\.?\s*)?([+-]?[\d.,'\s  ]*\d[\d.,'\s  ]*)(?:\s*([A-Za-z]{3,4})\.?)?$/;

export type AmountText = { amount: string; currency: string | null };

/** `text` as a plain decimal and its currency code (upper case), or null when it isn't an amount of that shape. */
export function splitAmountText(text: string): AmountText | null {
  const match = AMOUNT_TEXT.exec(text.trim());
  if (!match) return null;
  const [, prefix, number, suffix] = match;
  if (prefix && suffix) return null;

  let currency: string | null = null;
  const code = (prefix ?? suffix)?.toUpperCase();
  if (code) {
    currency = CURRENCY_ALIASES[code] ?? code;
    if (!/^[A-Z]{3}$/.test(currency)) return null;
  }

  let amount = number.replace(/[\s  ']/g, "");
  const lastComma = amount.lastIndexOf(",");
  const lastDot = amount.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    const decimal = lastComma > lastDot ? "," : ".";
    const grouping = decimal === "," ? "." : ",";
    amount = amount.split(grouping).join("").replace(",", ".");
  } else if (lastComma !== -1) {
    amount = amount.indexOf(",") === lastComma ? amount.replace(",", ".") : amount.split(",").join("");
  } else if (lastDot !== -1 && amount.indexOf(".") !== lastDot) {
    amount = amount.split(".").join("");
  }
  return { amount, currency };
}

/**
 * An MCP expense input with a text `amount` rewritten as a plain decimal, and the currency it named
 * moved to `amountCurrency` for the tool to check against the account's. Anything else is left as sent,
 * so the amount schema answers it with its usual field error.
 */
export function normalizeAmountInput(value: unknown): unknown {
  if (!value || typeof value !== "object" || !("amount" in value) || typeof value.amount !== "string") return value;
  const split = splitAmountText(value.amount);
  if (!split) return value;
  return { ...value, amount: split.amount, ...(split.currency && { amountCurrency: split.currency }) };
}
