import { priceBooking, refundPerSeat, SeatInput } from "./pricing.js";
import crypto from "crypto";
import { validateSelection } from "./seat-rules.js";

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

const results = specs.map(([id,atText,seatList,coupon]) => ({
 id, at: new Date(atText), seats: seats(seatList),
 price: priceBooking(seats(seatList),promotions,coupon,new Date(atText))
}));
console.log("Q1:");
for (const booking of results) console.log(`${booking.id}: ${booking.price.payablePoisha/100} BDT`);
console.log(`total: ${results.reduce((sum,b)=>sum+b.price.payablePoisha,0)/100} BDT`);

const businessDay = (date: Date) => new Intl.DateTimeFormat("en-CA", {
 timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"
}).format(date);
const daily = new Map<string,{bookings:string[];poisha:number}>();
const mismatches:string[]=[];
for (const booking of results) {
 const day=businessDay(booking.at);
 const bucket=daily.get(day) ?? {bookings:[],poisha:0};
 bucket.bookings.push(booking.id);
 bucket.poisha+=booking.price.payablePoisha;
 daily.set(day,bucket);
 if (day!==booking.at.toISOString().slice(0,10)) mismatches.push(booking.id);
}
console.log("\nQ2 (Asia/Dhaka revenue):");
for (const [day,bucket] of daily) console.log(`${day}: ${bucket.bookings.join(", ")} — ${bucket.poisha/100} BDT`);
console.log(`UTC-date mismatches: ${mismatches.join(", ")}`);

const b5=specs[4];
const bp=priceBooking(seats(b5[2]),promotions,b5[3],new Date(b5[1]));
console.log("\nQ3 B5:");
console.log(`gross=${bp.gross/100} BDT; earlyBird=${bp.earlyBird/100}; subtotal=${bp.subtotal/100}; STAGE15=${bp.couponStatus}; group discount=${bp.discount/100} BDT; fee=${bp.serviceFee/100}; VAT=${bp.vat/100}; payable=${bp.payablePoisha/100}`);

const b2=priceBooking(seats(specs[1][2]),promotions,specs[1][3],new Date(specs[1][1]));
const event=new Date("2027-01-15T13:00:00Z");
const cancel=new Date("2027-01-12T13:00:01Z");
const refund=refundPerSeat(b2.netPrices["C-3"],event,cancel)+refundPerSeat(b2.netPrices["C-4"],event,cancel);
console.log(`\nQ4: ${refund/100} BDT; 50% tier (71h59m59s to event)`);

console.log("\nQ5:");
const capacity = { VIP: 20, GOLD: 48, SILVER: 90 };
const sold = { VIP: 0, GOLD: 0, SILVER: 0 };
for (const booking of results) for (const seat of booking.seats) {
 if (booking.id==="B2" && ["C-3","C-4"].includes(seat.id)) continue;
 sold[seat.section as keyof typeof sold]++;
}
for (const section of Object.keys(capacity) as (keyof typeof capacity)[])
 console.log(`${section}: ${sold[section]}/${capacity[section]} = ${(100*sold[section]/capacity[section]).toFixed(2)}%`);

console.log("\nQ6:");
const row = Array.from({length:12},(_,i)=>({id:`C-${i+1}`,row_label:"C",number:i+1,status:"AVAILABLE"}));
const seen = new Set<number>([0]);
let pending=[0];
let solution: number|undefined;
while (pending.length && solution===undefined) {
 const next:number[]=[];
 for (const mask of pending) {
  const map=row.map((seat,i)=>({...seat,status:mask&(1<<i)?"SOLD":"AVAILABLE"}));
  const legal=map.filter(seat=>seat.status==="AVAILABLE" && !validateSelection(map,[seat.id],1).length);
  if (!legal.length) { solution=mask; break; }
  for (const seat of legal) {
   const candidate=mask|(1<<(seat.number-1));
   if (!seen.has(candidate)) { seen.add(candidate); next.push(candidate); }
  }
 }
 pending=next;
}
if (solution===undefined) throw new Error("No trapped seating arrangement found");
const blockers=row.filter((_,i)=>solution!&(1<<i)).map(seat=>seat.id);
console.log(`Minimum sold: ${blockers.length}. Arrangement: ${blockers.join(", ")}. Verified by breadth-first exploration of legal single-seat purchases.`);

const timestamp="1798700300";
const raw='{"event_id":"evt_1002","type":"payment.failed","payment_ref":"PAY-1002","amount":4060}';
const sig=crypto.createHmac("sha256","whsec_fullstack_test").update(`${timestamp}.${raw}`).digest("hex");
console.log(`\nQ7: ${sig}`);
