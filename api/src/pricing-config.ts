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
