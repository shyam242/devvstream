export type Promotion = {
  code: string;
  kind: "EARLY_BIRD" | "GROUP" | "COUPON";
  rateBps: number;
  startsAt: string | Date | null;
  endsAt: string | Date | null;
  minimumSeats: number;
  minimumSubtotalPoisha: number;
  capPoisha: number | null;
  discountName: string | null;
};
export type SeatInput = {
  id: string;
  row: string;
  number: number;
  section: string;
  pricePoisha: number;
  earlyBirdRateBps: number;
};

export type PriceResult = {
  gross: number;
  earlyBird: number;
  subtotal: number;
  discount: number;
  discountName: string | null;
  couponStatus: "NONE" | "INVALID_CODE" | "MINIMUM_NOT_MET" | "CUTOFF_PASSED" | "BETTER_DISCOUNT" | "APPLIED";
  serviceFee: number;
  vat: number;
  payablePoisha: number;
  netPrices: Record<string, number>;
};

const roundHalfUp = (numerator: bigint, denominator: bigint): bigint => {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return remainder * 2n >= denominator ? quotient + 1n : quotient;
};

const percentageBps = (amountPoisha: number, rateBps: number) =>
  Number(roundHalfUp(BigInt(amountPoisha) * BigInt(rateBps), 10_000n));

function isPromotionActive(promotion: Promotion, at: Date): boolean {
  const startsAt = promotion.startsAt ? new Date(promotion.startsAt).getTime() : null;
  const endsAt = promotion.endsAt ? new Date(promotion.endsAt).getTime() : null;
  return (startsAt === null || at.getTime() >= startsAt)
    && (endsAt === null || at.getTime() < endsAt);
}

const compareSeatOrder = (a: Pick<SeatInput, "row" | "number">, b: Pick<SeatInput, "row" | "number">) =>
  a.row.localeCompare(b.row) || a.number - b.number;

export function price_booking(
  seats: readonly SeatInput[],
  promotions: readonly Promotion[],
  coupon: string | null,
  at: Date
): PriceResult {
  if (!Number.isFinite(at.getTime())) throw new Error("Pricing time must be a valid date");
  if (seats.length === 0) throw new Error("At least one seat is required for pricing");
  const ids = new Set<string>();
  for (const seat of seats) {
    if (!seat.id || ids.has(seat.id)) throw new Error("Seat IDs must be present and unique");
    if (!Number.isSafeInteger(seat.pricePoisha) || seat.pricePoisha <= 0) {
      throw new Error(`Seat ${seat.id} must have a positive integer price in poisha`);
    }
    if (!Number.isSafeInteger(seat.number) || seat.number < 1) {
      throw new Error(`Seat ${seat.id} must have a positive seat number`);
    }
    if (!Number.isInteger(seat.earlyBirdRateBps) || seat.earlyBirdRateBps < 0 || seat.earlyBirdRateBps > 10000) {
      throw new Error(`Seat ${seat.id} has an invalid early-bird rate`);
    }
    ids.add(seat.id);
  }

  const gross = seats.reduce((sum, seat) => sum + seat.pricePoisha, 0);
  if (!Number.isSafeInteger(gross)) throw new Error("Booking gross exceeds the safe integer range for poisha");
  const earlyBirdPromotion = promotions.find(promotion => promotion.kind === "EARLY_BIRD");
  const earlyBySeat = seats.map(seat =>
    earlyBirdPromotion
      && isPromotionActive(earlyBirdPromotion, at)
      && seat.earlyBirdRateBps > 0
      ? percentageBps(seat.pricePoisha, seat.earlyBirdRateBps)
      : 0
  );
  const earlyBird = earlyBySeat.reduce((sum, amount) => sum + amount, 0);
  const afterEarly = seats.map((seat, index) => seat.pricePoisha - earlyBySeat[index]);
  const subtotal = afterEarly.reduce((sum, amount) => sum + amount, 0);

  let discount = 0;
  let discountName: PriceResult["discountName"] = null;
  const groupPromotion = promotions.find(promotion => promotion.kind === "GROUP");
  if (groupPromotion && isPromotionActive(groupPromotion, at) && seats.length >= groupPromotion.minimumSeats && subtotal >= groupPromotion.minimumSubtotalPoisha) {
    const groupDiscount = percentageBps(subtotal, groupPromotion.rateBps);
    discount = groupPromotion.capPoisha === null ? groupDiscount : Math.min(groupDiscount,groupPromotion.capPoisha);
    discountName = groupPromotion.discountName;
  }
  let couponStatus: PriceResult["couponStatus"] = "NONE";
  const normalizedCoupon = coupon?.trim().toUpperCase() || "";
  const couponPromotion = promotions.find(
    promotion => promotion.kind === "COUPON" && promotion.code.trim().toUpperCase() === normalizedCoupon
  );
  if (normalizedCoupon && !couponPromotion) {
    couponStatus = "INVALID_CODE";
  } else if (normalizedCoupon && couponPromotion && !isPromotionActive(couponPromotion, at)) {
    couponStatus = "CUTOFF_PASSED";
  } else if (normalizedCoupon && couponPromotion && (subtotal < couponPromotion.minimumSubtotalPoisha || seats.length < couponPromotion.minimumSeats)) {
    couponStatus = "MINIMUM_NOT_MET";
  } else if (normalizedCoupon && couponPromotion) {
    const calculatedDiscount = percentageBps(subtotal, couponPromotion.rateBps);
    const couponDiscount = couponPromotion.capPoisha === null
      ? calculatedDiscount
      : Math.min(calculatedDiscount, couponPromotion.capPoisha);
    if (couponDiscount > discount) {
      discount = couponDiscount;
      discountName = couponPromotion.discountName;
      couponStatus = "APPLIED";
    } else {
      couponStatus = "BETTER_DISCOUNT";
    }
  }

  const afterDiscount = subtotal - discount;
  const serviceFee = Math.max(4_000, Math.min(15_000, percentageBps(afterDiscount, 250)));
  const vatBase = afterDiscount + serviceFee;
  if (!Number.isSafeInteger(vatBase)) throw new Error("Booking VAT base exceeds the safe integer range for poisha");
  const vat = percentageBps(vatBase, 500);
  const payableBeforeWholeBdtRounding = afterDiscount + serviceFee + vat;
  if (!Number.isSafeInteger(payableBeforeWholeBdtRounding)) {
    throw new Error("Booking payable exceeds the safe integer range for poisha");
  }
  const payablePoisha = Number(roundHalfUp(BigInt(payableBeforeWholeBdtRounding), 100n)) * 100;

  const shares = seats.map((seat, index) => {
    const numerator = BigInt(afterEarly[index]) * BigInt(discount);
    return {
      seat,
      afterEarlyPrice: afterEarly[index],
      discountShare: subtotal === 0 ? 0 : Number(numerator / BigInt(subtotal)),
      remainder: subtotal === 0 ? 0n : numerator % BigInt(subtotal)
    };
  });
  let remainingDiscount = discount - shares.reduce((sum, share) => sum + share.discountShare, 0);
  const remainderOrder = [...shares].sort((a, b) =>
    a.remainder === b.remainder
      ? compareSeatOrder(a.seat, b.seat)
      : a.remainder > b.remainder ? -1 : 1
  );
  for (const share of remainderOrder) {
    if (remainingDiscount === 0) break;
    share.discountShare++;
    remainingDiscount--;
  }
  if (remainingDiscount !== 0) throw new Error("Could not allocate the booking discount");

  const netPrices: Record<string, number> = {};
  for (const share of shares) {
    netPrices[share.seat.id] = share.afterEarlyPrice - share.discountShare;
  }
  if (Object.values(netPrices).reduce((sum, amount) => sum + amount, 0) !== afterDiscount) {
    throw new Error("Seat net prices do not equal the discounted subtotal");
  }

  return {
    gross,
    earlyBird,
    subtotal,
    discount,
    discountName,
    couponStatus,
    serviceFee,
    vat,
    payablePoisha,
    netPrices
  };
}

export const priceBooking = price_booking;

export function refundPerSeat(netPricePoisha: number, eventStartsAt: Date, at: Date): number {
  if (!Number.isSafeInteger(netPricePoisha) || netPricePoisha < 0) {
    throw new Error("Refund basis must be a non-negative integer number of poisha");
  }
  if (!Number.isFinite(eventStartsAt.getTime()) || !Number.isFinite(at.getTime())) {
    throw new Error("Refund dates must be valid");
  }
  const hours = (eventStartsAt.getTime() - at.getTime()) / 3_600_000;
  const percent = hours >= 72 ? 90n : hours >= 24 ? 50n : 0n;
  return Number(roundHalfUp(BigInt(netPricePoisha) * percent, 100n));
}
