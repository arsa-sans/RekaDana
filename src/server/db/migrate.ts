import { loadEnvConfig } from "@next/env";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import * as path from "node:path";
import ws from "ws";

loadEnvConfig(process.cwd());

if (!neonConfig.webSocketConstructor && typeof WebSocket === "undefined") {
  neonConfig.webSocketConstructor = ws;
}

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL_UNPOOLED atau DATABASE_URL harus diset.");
  }

  const pool = new Pool({ connectionString: url });
  const db = drizzle({ client: pool });

  try {
    console.log("Menjalankan migrasi database...");
    await migrate(db, {
      migrationsFolder: path.join(__dirname, "migrations"),
    });
    console.log("Migrasi selesai.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Migrasi gagal:", err);
  process.exit(1);
});
