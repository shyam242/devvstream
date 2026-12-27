import { migrate, pool } from "./db.js";

try {
  await migrate();
  console.log("Database migrations completed.");
} catch (error) {
  console.error("Database migrations failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
