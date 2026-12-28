import test from "node:test";
import assert from "node:assert/strict";
import { price_booking, refundPerSeat, SeatInput } from "../src/pricing.js";

const promotions = [
  {
    code: "P1",
    kind: "EARLY_BIRD",
    rateBps: 1200,
    startsAt: null,
    endsAt: "2027-01-01T00:00:00+06:00",
    minimumSeats: 1,
    minimumSubtotalPoisha: 0,
    capPoisha: null,
    discountName: null
  },
  {
    code: "P2",
    kind: "GROUP",
    rateBps: 800,
    startsAt: null,
    endsAt: null,
    minimumSeats: 4,
    minimumSubtotalPoisha: 0,
    capPoisha: null,
    discountName: "P2"
  },
  {
    code: "STAGE15",
    kind: "COUPON",
    rateBps: 1500,
    startsAt: null,
    endsAt: "2027-01-10T00:00:00+06:00",
    minimumSeats: 1,
    minimumSubtotalPoisha: 500_000,
    capPoisha: 60_000,
    discountName: "P3"
  }
] as const;
const seat = (id: string, priceBdt: number, row = id[0], number = Number(id.slice(2))): SeatInput => ({
  id,
  row,
  number,
  section: priceBdt === 2250 ? "GOLD" : priceBdt === 1275 ? "SILVER" : "VIP",
  pricePoisha: priceBdt * 100,
  earlyBirdRateBps: priceBdt === 2250 || priceBdt === 1275 ? 1200 : 0
});
const beforeCutoffs = new Date("2026-12-31T17:59:59Z");

test("TC-08 prices whole booking in integer poisha", () => {
  const price = price_booking([
    seat("C-1", 2250, "C", 1),
    seat("C-2", 2250, "C", 2),
    seat("G-1", 1275, "G", 1),
    seat("G-2", 1275, "G", 2),
    seat("G-3", 1275, "G", 3)
  ], promotions, "STAGE15", beforeCutoffs);

  assert.equal(price.gross, 832_500);
  assert.equal(price.earlyBird, 99_900);
  assert.equal(price.subtotal, 732_600);
  assert.equal(price.discountName, "P3");
  assert.equal(price.couponStatus, "APPLIED");
  assert.equal(price.discount, 60_000);
  assert.equal(price.serviceFee, 15_000);
  assert.equal(price.vat, 34_380);
  assert.equal(price.payablePoisha, 722_000);
});

test("TC-11 rounds each percentage half-up to poisha, then payable to whole BDT", () => {
  const price = price_booking([
    seat("H-1", 1275, "H", 1),
    seat("H-2", 1275, "H", 2),
    seat("H-3", 1275, "H", 3),
    seat("H-4", 1275, "H", 4)
  ], promotions, "STAGE15", beforeCutoffs);

  assert.equal(price.gross, 510_000);
  assert.equal(price.earlyBird, 61_200);
  assert.equal(price.subtotal, 448_800);
  assert.equal(price.discountName, "P2");
  assert.equal(price.couponStatus, "MINIMUM_NOT_MET");
  assert.equal(price.discount, 35_904);
  assert.equal(price.serviceFee, 10_322);
  assert.equal(price.vat, 21_161);
  assert.equal(price.payablePoisha, 444_400);
});

test("P2 wins ties against the capped coupon", () => {
  const seats = [1, 2, 3, 4].map(number => ({
    id: `V-${number}`,
    row: "V",
    number,
    section: "VIP",
    pricePoisha: 187_500,
    earlyBirdRateBps: 0
  }));
  const price = price_booking(seats, promotions, "STAGE15", new Date("2027-01-05T00:00:00Z"));
  assert.equal(price.subtotal, 750_000);
  assert.equal(price.discount, 60_000);
  assert.equal(price.discountName, "P2");
  assert.equal(price.couponStatus, "BETTER_DISCOUNT");
});

test("coupon requires the minimum subtotal and is closed at its Dhaka cutoff", () => {
  const seats = [1, 2].map(number => ({
    id: `V-${number}`,
    row: "V",
    number,
    section: "VIP",
    pricePoisha: 250_000,
    earlyBirdRateBps: 0
  }));
  const couponPromotion = promotions.filter(promotion => promotion.kind === "COUPON");
  const beforeCouponCutoff = price_booking(seats, couponPromotion, "STAGE15", new Date("2027-01-09T17:59:59Z"));
  const atCouponCutoff = price_booking(seats, couponPromotion, "STAGE15", new Date("2027-01-09T18:00:00Z"));
  assert.equal(beforeCouponCutoff.discount, 60_000);
  assert.equal(beforeCouponCutoff.couponStatus, "APPLIED");
  assert.equal(atCouponCutoff.discount, 0);
  assert.equal(atCouponCutoff.couponStatus, "CUTOFF_PASSED");

  const invalidCoupon = price_booking(
    seats.slice(0, 2),
    promotions,
    "UNKNOWN",
    new Date("2026-12-27T12:00:00+06:00")
  );
  assert.equal(invalidCoupon.couponStatus, "INVALID_CODE");
  assert.equal(invalidCoupon.discount, 0);
});

test("booking discount is allocated in poisha and net seat prices add to the discounted subtotal", () => {
  const seats = [
    seat("C-1", 2250, "C", 1),
    seat("C-2", 2250, "C", 2),
    seat("G-1", 1275, "G", 1),
    seat("G-2", 1275, "G", 2),
    seat("G-3", 1275, "G", 3)
  ];
  const price = price_booking(seats, promotions, "STAGE15", beforeCutoffs);
  assert.equal(price.netPrices["C-1"], 181_783);
  assert.equal(price.netPrices["C-2"], 181_784);
  assert.equal(price.netPrices["G-1"], 103_011);
  assert.equal(price.netPrices["G-2"], 103_011);
  assert.equal(price.netPrices["G-3"], 103_011);
  assert.equal(Object.values(price.netPrices).reduce((sum, net) => sum + net, 0), price.subtotal - price.discount);
});

test("refund tiers use integer poisha and the exact 72/24-hour boundaries", () => {
  const starts = new Date("2027-01-15T13:00:00Z");
  const netPrice = 10_001;
  assert.equal(refundPerSeat(netPrice, starts, new Date(starts.getTime() - 72 * 3_600_000)), 9_001);
  assert.equal(refundPerSeat(netPrice, starts, new Date(starts.getTime() - 24 * 3_600_000)), 5_001);
  assert.equal(refundPerSeat(netPrice, starts, new Date(starts.getTime() - 23 * 3_600_000)), 0);
});

test("TC-09: early bird ends exactly at Dhaka midnight", () => {
  const x = [seat("C-1",2250),seat("C-2",2250),seat("G-1",1275),seat("G-2",1275),seat("G-3",1275)];
  const price = price_booking(x,promotions,"STAGE15",new Date("2027-01-01T00:00:00+06:00"));
  assert.equal(price.earlyBird,0);
  assert.equal(price.subtotal,832500);
  assert.equal(price.discount,66600);
  assert.equal(price.discountName,"P2");
  assert.equal(price.serviceFee,15000);
  assert.equal(price.vat,39045);
  assert.equal(price.payablePoisha,819900);
});
test("TC-10: six VIP seats choose the group discount", () => {
  const y=Array.from({length:6},(_,i)=>seat(`A-${i+1}`,3500));
  const price=price_booking(y,promotions,"STAGE15",new Date("2027-01-01T00:00:00+06:00"));
  assert.equal(price.discount,168000);
  assert.equal(price.vat,97350);
  assert.equal(price.payablePoisha,2044400);
});
test("TC-13: exact partial refund at boundary and one second later", () => {
  const x = [seat("C-1",2250),seat("C-2",2250),seat("G-1",1275),seat("G-2",1275),seat("G-3",1275)];
  const price = price_booking(x,promotions,"STAGE15",beforeCutoffs);
  const event = new Date("2027-01-15T19:00:00+06:00");
  const refund=(at:string)=>["C-1","G-3"].map(id=>refundPerSeat(price.netPrices[id],event,new Date(at)));
  assert.deepEqual(refund("2027-01-12T19:00:00+06:00"),[163605,92710]);
  assert.deepEqual(refund("2027-01-12T19:00:01+06:00"),[90892,51506]);
});

test("pricing handles a fully discounted alternate venue without division by zero",()=>{
  const free={...seat("X-1",100),earlyBirdRateBps:10000};
  const result=price_booking([free],promotions,null,beforeCutoffs);
  assert.equal(result.subtotal,0);
  assert.equal(result.netPrices["X-1"],0);
  assert.equal(result.serviceFee,4000);
  assert.equal(result.payablePoisha,4200);
});
