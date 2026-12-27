import { pool } from "./db.js";
import { seedLarge } from "./seed-large.js";

try {
  await seedLarge();
} catch (error) {
  console.error("Could not create large report fixture:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
