import { pool } from "./db.js";
import { randomUUID } from "crypto";
import { priceBooking, SeatInput } from "./pricing.js";
import { hashPassword } from "./auth.js";
import { loadEventPromotions } from "./pricing-config.js";

export async function seed() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('winter-concert'))");
  const customerPasswordHash = await hashPassword("ConcertDemo!2026");
  const organizerPasswordHash = await hashPassword("OrganizerDemo!2026");
  await client.query(`
    INSERT INTO users(id,email,name,role,password_hash)
    VALUES
      ('customer-1','seed-customer@seed.invalid','Seed Customer','customer',$1),
      ('organizer-1','seed-organizer@seed.invalid','Seed Organizer','organizer',$2)
    ON CONFLICT (id) DO UPDATE
    SET password_hash=COALESCE(users.password_hash,EXCLUDED.password_hash)
  `, [customerPasswordHash, organizerPasswordHash]);
  const existingEvent = await client.query("SELECT 1 FROM events WHERE id='winter-concert'");
  if (existingEvent.rowCount) {
    await client.query("COMMIT");
    return;
  }
  await client.query("INSERT INTO events(id,name,starts_at,organizer_id) VALUES ('winter-concert','Dhaka Winter Concert','2027-01-15T13:00:00Z','organizer-1') ON CONFLICT (id) DO NOTHING");
  for (const [id,name,price,capacity,earlyBirdRateBps] of [
    ["vip","VIP",350000,20,0],
    ["gold","GOLD",225000,48,1200],
    ["silver","SILVER",127500,90,1200]
  ] as [string,string,number,number,number][]) {
    await client.query(`
      INSERT INTO sections(id,event_id,name,price_poisha,capacity,early_bird_rate_bps)
      VALUES ($1,'winter-concert',$2,$3,$4,$5)
      ON CONFLICT (id) DO UPDATE
      SET price_poisha=EXCLUDED.price_poisha,
        early_bird_rate_bps=EXCLUDED.early_bird_rate_bps
    `, [id,name,price,capacity,earlyBirdRateBps]);
  }
  await client.query(`
    INSERT INTO event_promotions(
      event_id,code,kind,rate_bps,ends_at,minimum_seats,
      minimum_subtotal_poisha,cap_poisha,discount_name
    ) VALUES
      ('winter-concert','P1','EARLY_BIRD',1200,'2027-01-01T00:00:00+06:00',1,0,NULL,NULL),
      ('winter-concert','P2','GROUP',800,NULL,4,0,NULL,'P2'),
      ('winter-concert','STAGE15','COUPON',1500,'2027-01-10T00:00:00+06:00',1,500000,60000,'P3')
    ON CONFLICT (event_id,code) DO UPDATE SET
      kind=EXCLUDED.kind,
      rate_bps=EXCLUDED.rate_bps,
      ends_at=EXCLUDED.ends_at,
      minimum_seats=EXCLUDED.minimum_seats,
      minimum_subtotal_poisha=EXCLUDED.minimum_subtotal_poisha,
      cap_poisha=EXCLUDED.cap_poisha,
      discount_name=EXCLUDED.discount_name
  `);
  const promotions = await loadEventPromotions(client, "winter-concert");
  for (const row of ["A","B"]) for (let n=1;n<=10;n++) await client.query("INSERT INTO seats(id,event_id,section_id,row_label,number,status) VALUES ($1,'winter-concert','vip',$2,$3,'AVAILABLE') ON CONFLICT(id) DO NOTHING",[`${row}-${n}`,row,n]);
  for (const row of ["C","D","E","F"]) for (let n=1;n<=12;n++) await client.query("INSERT INTO seats(id,event_id,section_id,row_label,number,status) VALUES ($1,'winter-concert','gold',$2,$3,'AVAILABLE') ON CONFLICT(id) DO NOTHING",[`${row}-${n}`,row,n]);
  for (const row of ["G","H","J","K","L","M"]) for (let n=1;n<=15;n++) await client.query("INSERT INTO seats(id,event_id,section_id,row_label,number,status) VALUES ($1,'winter-concert','silver',$2,$3,'AVAILABLE') ON CONFLICT(id) DO NOTHING",[`${row}-${n}`,row,n]);

  const bookings=[
    ["B1","2026-12-30T17:45:00Z",["A-1","A-2"],null],
    ["B2","2026-12-30T18:15:00Z",["C-1","C-2","C-3","C-4"],"STAGE15"],
    ["B3","2026-12-31T17:59:59Z",["G-1","G-2","G-3"],"STAGE15"],
    ["B4","2026-12-31T18:00:00Z",["G-4","G-5","G-6"],"STAGE15"],
    ["B5","2027-01-09T18:00:00Z",["D-5","D-6","D-7","H-8"],"STAGE15"],
    ["B6","2027-01-10T06:30:00Z",["A-3","A-4","A-5","A-6","A-7","A-8"],null],
  ] as [string,string,string[],string|null][];
  for(const [id,atText,ids,coupon] of bookings){
    const sr=await client.query(`
      SELECT s.id,s.row_label AS row,s.number,sec.name AS section,
        sec.price_poisha AS "pricePoisha",sec.early_bird_rate_bps AS "earlyBirdRateBps"
      FROM seats s JOIN sections sec ON sec.id=s.section_id
      WHERE s.id=ANY($1::text[])
    `,[ids]);
    const seats=sr.rows.map((row: SeatInput & { pricePoisha: string | number }) => ({ ...row, pricePoisha: Number(row.pricePoisha) }));
    if(!seats.length)continue;
    const at=new Date(atText);
    const p=priceBooking(seats,promotions,coupon,at);
    const exists=await client.query("SELECT id FROM bookings WHERE id=$1",[id]);
    if(!exists.rows[0]){
      await client.query(`INSERT INTO bookings(id,event_id,user_id,status,payment_ref,payable_poisha,gross_poisha,early_bird_poisha,
        subtotal_poisha,discount_poisha,discount_name,service_fee_poisha,vat_poisha,held_at,expires_at,paid_at,created_at)
        VALUES($1,'winter-concert','customer-1','PAID',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [id,`PAY-${id}`,p.payablePoisha,p.gross,p.earlyBird,p.subtotal,p.discount,p.discountName,p.serviceFee,p.vat,at,new Date(at.getTime()+480000),at,at]);
      for(const seat of seats){
        await client.query("INSERT INTO booking_seats(booking_id,seat_id,net_price_poisha) VALUES($1,$2,$3)",[id,seat.id,p.netPrices[seat.id]]);
        await client.query("UPDATE seats SET status='SOLD' WHERE id=$1",[seat.id]);
        await client.query("INSERT INTO tickets(id,booking_id,seat_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[`${id}-${seat.id}`,id,seat.id]);
      }
    }
  }
  await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}
