import { formatBdt, formatCompactPoisha, formatMoneyLabel } from "../currency";
import type { PoishaAmount } from "../currency";

export default function MoneyAmount({
  poisha,
  compact = false,
  className = ""
}: {
  poisha: PoishaAmount;
  compact?: boolean;
  className?: string;
}) {
  const poishaDisplay = formatCompactPoisha(poisha);
  return (
    <span
      className={`money-amount${compact ? " money-amount-compact" : ""}${className ? ` ${className}` : ""}`}
      role="group"
      aria-label={formatMoneyLabel(poisha)}
    >
      <strong>{poishaDisplay.amount}</strong>
      <small>{formatBdt(poisha)}{poishaDisplay.remainder ? ` · ${poishaDisplay.remainder}` : ""}</small>
    </span>
  );
}
