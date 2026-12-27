import { priceBooking, refundPerSeat, SeatInput } from "./pricing.js";
import crypto from "crypto";

const promotions = [
  {
    code: "P1", kind: "EARLY_BIRD" as const, rateBps: 1200, startsAt: null,
    endsAt: "2027-01-01T00:00:00+06:00", minimumSeats: 1,
    minimumSubtotalPoisha: 0, capPoisha: null, discountName: null
  },
  {
    code: "P2", kind: "GROUP" as const, rateBps: 800, startsAt: null,
    endsAt: null, minimumSeats: 4, minimumSubtotalPoisha: 0,
    capPoisha: null, discountName: "P2"
  },
  {
    code: "STAGE15", kind: "COUPON" as const, rateBps: 1500, startsAt: null,
    endsAt: "2027-01-10T00:00:00+06:00", minimumSeats: 1,
    minimumSubtotalPoisha: 500000, capPoisha: 60000, discountName: "P3"
  }
];

const seats=(entries:[string,number,number][])=>entries.map(([id,price,number])=>{
 const row=id.charAt(0);
 const section=price===2250?"GOLD":price===1275?"SILVER":"VIP";
 return {id,row,number,section,pricePoisha:price*100,earlyBirdRateBps:section==="VIP"?0:1200};
}) as SeatInput[];

const specs: [string,string,[string,number,number][],string|null][]=[
 ["B1","2026-12-30T17:45:00Z",[["A-1",3500,1],["A-2",3500,2]] as [string,number,number][],null],
 ["B2","2026-12-30T18:15:00Z",[["C-1",2250,1],["C-2",2250,2],["C-3",2250,3],["C-4",2250,4]] as [string,number,number][],"STAGE15"],
 ["B3","2026-12-31T17:59:59Z",[["G-1",1275,1],["G-2",1275,2],["G-3",1275,3]] as [string,number,number][],"STAGE15"],
 ["B4","2026-12-31T18:00:00Z",[["G-4",1275,4],["G-5",1275,5],["G-6",1275,6]] as [string,number,number][],"STAGE15"],
 ["B5","2027-01-09T18:00:00Z",[["D-5",2250,5],["D-6",2250,6],["D-7",2250,7],["H-8",1275,8]] as [string,number,number][],"STAGE15"],
 ["B6","2027-01-10T06:30:00Z",["A-3","A-4","A-5","A-6","A-7","A-8"].map((id,i)=>[id,3500,i+3] as [string,number,number]),null],
];

let totalPoisha=0;
console.log("Q1:");
for(const [id,atText,seatList,coupon] of specs){
 const p=priceBooking(seats(seatList),promotions,coupon,new Date(atText));
 totalPoisha+=p.payablePoisha; console.log(`${id}: ${p.payablePoisha/100} BDT`);
}
console.log(`total: ${totalPoisha/100} BDT`);

console.log("\nQ2 (Asia/Dhaka):");
for(const [id,atText] of specs) {
 const dhaka=new Date(atText).toLocaleString("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"});
 console.log(`${id}: ${dhaka}`);
}
console.log("UTC-date mismatches: B2 (UTC 2026-12-30; Dhaka 2026-12-31) and B4 (UTC 2026-12-31; Dhaka 2027-01-01)");

const b5=specs[4];
const bp=priceBooking(seats(b5[2]),promotions,b5[3],new Date(b5[1]));
console.log("\nQ3 B5:");
console.log(`gross=${bp.gross/100} BDT; earlyBird=${bp.earlyBird/100}; subtotal=${bp.subtotal/100}; STAGE15=${bp.couponStatus}; group discount=${bp.discount/100} BDT; fee=${bp.serviceFee/100}; VAT=${bp.vat/100}; payable=${bp.payablePoisha/100}`);

const b2=priceBooking(seats(specs[1][2]),promotions,specs[1][3],new Date(specs[1][1]));
const event=new Date("2027-01-15T13:00:00Z");
const cancel=new Date("2027-01-12T13:00:01Z");
const refund=refundPerSeat(b2.netPrices["C-3"],event,cancel)+refundPerSeat(b2.netPrices["C-4"],event,cancel);
console.log(`\nQ4: ${refund/100} BDT; 50% tier (71h59m59s to event)`);

console.log("\nQ5: VIP 8/20=40.00%; GOLD 5/48=10.42%; SILVER 6/90=6.67% after Q4.");
console.log("\nQ6: 4 sold seats is the minimum to make every remaining single-seat request create a new lonely seat. Arrangement: sell C-1, C-4, C-7, C-10, leaving four adjacent pairs. With only 3 sold seats there are at most 4 free runs, so 9 free seats force a run of at least 3; an end seat in that run can be booked without creating a singleton.");

const timestamp="1798700300";
const raw='{"event_id":"evt_1002","type":"payment.failed","payment_ref":"PAY-1002","amount":4060}';
const sig=crypto.createHmac("sha256","whsec_fullstack_test").update(`${timestamp}.${raw}`).digest("hex");
console.log(`\nQ7: ${sig}`);
