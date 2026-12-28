import test from "node:test";
import assert from "node:assert/strict";
import { findWaitlistSeats, validateSelection, type SeatState } from "../src/seat-rules.js";

function row(label: string, count=12, sold: number[]=[]): SeatState[] {
  return Array.from({length:count},(_,i)=>({id:`${label}-${i+1}`,row_label:label,number:i+1,status:sold.includes(i+1)?"SOLD":"AVAILABLE"}));
}
test("TC-01: more than six seats is rejected",()=>{
  const seats=row("C");
  assert.equal(validateSelection(seats,seats.slice(0,7).map(s=>s.id),6)[0].ruleId,"MAX_SEATS");
});
test("TC-02: new lonely seat blocked, adjacent legal choice accepted",()=>{
  const seats=row("C",12,[1,2,3,4]);
  assert.deepEqual(validateSelection(seats,["C-6","C-7"],6)[0].seats,["C-5"]);
  assert.deepEqual(validateSelection(seats,["C-5","C-6"],6),[]);
});
test("TC-03: all new lonely seats reported",()=>{
  assert.deepEqual(validateSelection(row("D"),["D-2","D-3","D-5"],6)[0].seats,["D-1","D-4"]);
});
test("TC-04: already lonely seat can be purchased",()=>{
  assert.deepEqual(validateSelection(row("F",12,[1,3]),["F-2"],6),[]);
});
test("hold reports max, unknown, taken and lonely violations together",()=>{
  const violations=validateSelection(row("C",12,[1]),["C-1","C-3","X-1"],2);
  assert.deepEqual(violations.map(v=>v.ruleId),["MAX_SEATS","INVALID_SEAT","SEAT_TAKEN","LONELY_SEAT"]);
  assert.deepEqual(violations.find(v=>v.ruleId==="SEAT_TAKEN")?.seats,["C-1"]);
  assert.deepEqual(violations.find(v=>v.ruleId==="LONELY_SEAT")?.seats,["C-2"]);
});
test("waitlist applies lonely-seat and dynamic maximum rules",()=>{
  const seats=row("C",12,[1,4,7,10]);
  const section=new Set(seats.map(s=>s.id));
  assert.equal(findWaitlistSeats(seats,section,1,6),null);
  assert.deepEqual(findWaitlistSeats(seats,section,2,6),["C-2","C-3"]);
  assert.equal(findWaitlistSeats(seats,section,2,1),null);
});
