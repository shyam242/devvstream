export type PoishaAmount = number | string | bigint;

function asPoisha(value: PoishaAmount): bigint {
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new Error("Poisha amounts must be safe integers");
  }
  return BigInt(value);
}

export function formatPoisha(value: PoishaAmount): string {
  return formatCompactPoisha(value).amount;
}

export function formatCompactPoisha(value: PoishaAmount): { amount: string; remainder: string } {
  const amount = asPoisha(value);
  if (amount > BigInt(-1000) && amount < BigInt(1000)) {
    return { amount: `${amount.toLocaleString("en-BD")} poisha`, remainder: "" };
  }

  const thousands = amount / BigInt(1000);
  const remainder = amount % BigInt(1000);
  const remainderText = remainder === BigInt(0)
    ? ""
    : `${remainder > BigInt(0) ? "+" : "−"}${(remainder < BigInt(0) ? -remainder : remainder).toLocaleString("en-BD")} poisha`;
  return {
    amount: `${thousands.toLocaleString("en-BD")}K poisha`,
    remainder: remainderText
  };
}

export function formatBdt(value: PoishaAmount): string {
  const amount = asPoisha(value);
  const negative = amount < BigInt(0);
  const absolute = negative ? -amount : amount;
  const taka = absolute / BigInt(100);
  const poisha = String(absolute % BigInt(100)).padStart(2, "0");
  return `BDT ${negative ? "-" : ""}${taka.toLocaleString("en-BD")}.${poisha}`;
}

export function formatMoneyLabel(value: PoishaAmount): string {
  const formatted = formatCompactPoisha(value);
  return `${formatted.amount}${formatted.remainder ? ` · ${formatted.remainder}` : ""} (${formatBdt(value)})`;
}
