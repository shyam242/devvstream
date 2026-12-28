import type { PoolClient } from "pg";
import type { Promotion } from "./pricing.js";

type PromotionRow = {
  code: string;
  kind: Promotion["kind"];
  rate_bps: number;
  starts_at: Date | null;
  ends_at: Date | null;
  minimum_seats: number;
  minimum_subtotal_poisha: number | string;
  cap_poisha: number | string | null;
  discount_name: string | null;
};

type Queryable = Pick<PoolClient, "query">;

export async function loadEventPromotions(queryable: Queryable, eventId: string): Promise<Promotion[]> {
  const result = await queryable.query<PromotionRow>(`
    SELECT code,kind,rate_bps,starts_at,ends_at,minimum_seats,
      minimum_subtotal_poisha,cap_poisha,discount_name
    FROM event_promotions
    WHERE event_id=$1
  `, [eventId]);
  return result.rows.map(promotion => ({
    code: promotion.code,
    kind: promotion.kind,
    rateBps: Number(promotion.rate_bps),
    startsAt: promotion.starts_at,
    endsAt: promotion.ends_at,
    minimumSeats: Number(promotion.minimum_seats),
    minimumSubtotalPoisha: Number(promotion.minimum_subtotal_poisha),
    capPoisha: promotion.cap_poisha === null ? null : Number(promotion.cap_poisha),
    discountName: promotion.discount_name
  }));
}

import type { SeatInput } from "./pricing.js";

export type HoldPricingSnapshot = { seats: SeatInput[]; promotions: Promotion[] };

export async function captureHoldPricing(queryable: Queryable, eventId: string, seatIds: readonly string[]): Promise<HoldPricingSnapshot> {
  const rows = await queryable.query<SeatInput & {pricePoisha: string | number}>(`
    SELECT s.id,s.row_label AS row,s.number,sec.name AS section,
      sec.price_poisha AS "pricePoisha",sec.early_bird_rate_bps AS "earlyBirdRateBps"
    FROM seats s JOIN sections sec ON sec.id=s.section_id
    WHERE s.event_id=$1 AND s.id=ANY($2::text[]) ORDER BY s.row_label,s.number
  `, [eventId,seatIds]);
  if (rows.rows.length !== seatIds.length) throw new Error("Cannot snapshot unavailable event seats");
  return {
    seats: rows.rows.map(seat => ({...seat, pricePoisha:Number(seat.pricePoisha),earlyBirdRateBps:Number(seat.earlyBirdRateBps)})),
    promotions: await loadEventPromotions(queryable,eventId)
  };
}

/** Previously created holds do not have a snapshot; use the active seat list for backward compatibility. */
export async function getHoldPricing(queryable: Queryable, hold: {id:string;event_id:string;pricing_snapshot?: HoldPricingSnapshot|null}) {
  if (hold.pricing_snapshot) return hold.pricing_snapshot;
  const result = await queryable.query<{seat_id:string}>("SELECT seat_id FROM hold_seats WHERE hold_id=$1 ORDER BY seat_id",[hold.id]);
  return captureHoldPricing(queryable,hold.event_id,result.rows.map(row=>row.seat_id));
}
