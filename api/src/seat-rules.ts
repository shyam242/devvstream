export type SeatState = { id: string; row_label: string; number: number; status: string };
export type HoldViolation = { ruleId: string; seats: string[]; message: string };

function lonelySeats(seats: readonly SeatState[], selected = new Set<string>()) {
  const rows = new Map<string, SeatState[]>();
  for (const seat of seats) {
    const row = rows.get(seat.row_label) ?? [];
    row.push(seat);
    rows.set(seat.row_label, row);
  }
  const free = (seat: SeatState | undefined) =>
    !!seat && seat.status === "AVAILABLE" && !selected.has(seat.id);
  const lonely = new Set<string>();
  for (const row of rows.values()) {
    row.sort((a, b) => a.number - b.number);
    row.forEach((seat, index) => {
      if (free(seat) && !free(row[index - 1]) && !free(row[index + 1])) lonely.add(seat.id);
    });
  }
  return lonely;
}

export function validateSelection(seats: readonly SeatState[], ids: readonly string[], maxSeats: number): HoldViolation[] {
  const selected = [...new Set(ids)];
  const byId = new Map(seats.map(seat => [seat.id, seat]));
  const violations: HoldViolation[] = [];
  if (!selected.length || selected.length > maxSeats) {
    violations.push({ ruleId: "MAX_SEATS", seats: selected, message: selected.length
      ? `A booking has at most ${maxSeats} seats` : "Select at least one seat" });
  }
  const unknown = selected.filter(id => !byId.has(id));
  const taken = selected.filter(id => byId.has(id) && byId.get(id)!.status !== "AVAILABLE");
  if (unknown.length) violations.push({ ruleId: "INVALID_SEAT", seats: unknown, message: "These seats do not belong to this event" });
  if (taken.length) violations.push({ ruleId: "SEAT_TAKEN", seats: taken, message: "These seats are already held or sold" });
  const before = lonelySeats(seats);
  const after = lonelySeats(seats, new Set(selected));
  const newLonely = [...after].filter(id => !before.has(id)).sort();
  if (newLonely.length) violations.push({ ruleId: "LONELY_SEAT", seats: newLonely, message: `This selection would leave new lonely seat(s): ${newLonely.join(", ")}` });
  return violations;
}

/** Find a legal consecutive selection for the waitlist; never bypass normal hold rules. */
export function findWaitlistSeats(seats: readonly SeatState[], sectionIds: ReadonlySet<string>, count: number, maxSeats: number): string[] | null {
  const rows = new Map<string, SeatState[]>();
  for (const seat of seats) {
    const row = rows.get(seat.row_label) ?? [];
    row.push(seat);
    rows.set(seat.row_label, row);
  }
  for (const row of rows.values()) {
    row.sort((a,b) => a.number-b.number);
    for (let i = 0; i + count <= row.length; i++) {
      const candidate = row.slice(i,i+count);
      if (candidate.every(seat => sectionIds.has(seat.id) && seat.status === "AVAILABLE")) {
        const ids = candidate.map(seat => seat.id);
        if (!validateSelection(seats, ids, maxSeats).length) return ids;
      }
    }
  }
  return null;
}
