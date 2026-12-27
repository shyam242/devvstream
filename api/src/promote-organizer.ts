import { pool } from "./db.js";

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error("Usage: npm run promote-organizer -- user@example.com");
  process.exitCode = 1;
} else {
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    const result = await client.query(
      "UPDATE users SET role='organizer' WHERE email=$1 RETURNING id,email",
      [email]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      inTransaction = false;
      console.error(`No user found for ${email}. Create a customer account first.`);
      process.exitCode = 1;
    } else {
      const user = result.rows[0];
      const assigned = await client.query(
        "UPDATE events SET organizer_id=$1 WHERE id='winter-concert' AND organizer_id='organizer-1'",
        [user.id]
      );
      const alreadyOwned = await client.query(
        "SELECT 1 FROM events WHERE id='winter-concert' AND organizer_id=$1",
        [user.id]
      );
      await client.query("COMMIT");
      inTransaction = false;
      console.log(`Organizer access granted to ${user.email}.`);
      if (assigned.rowCount || alreadyOwned.rowCount) {
        console.log("The seeded winter-concert event is assigned to this organizer.");
      } else {
        console.warn("No event was reassigned; organizers can only view events assigned to them.");
      }
    }
  } catch (error) {
    if (inTransaction) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Could not roll back organizer promotion:", rollbackError);
      }
    }
    console.error("Could not grant organizer access:", error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}
