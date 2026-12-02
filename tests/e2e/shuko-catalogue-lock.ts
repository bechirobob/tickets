import { mkdir, open, unlink } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

// Local Shuko browser tests share D1. External checks never lock or write.
export async function lockLocalShukoCatalogue() {
  await mkdir(".wrangler", { recursive: true });
  const path = ".wrangler/shuko-flyer-fixture.lock";
  const until = Date.now() + 125_000;
  for (;;) {
    try {
      const lock = await open(path, "wx", 0o600);
      return async () => {
        try { await lock.close(); } finally { await unlink(path); }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= until) throw new Error("Timed out waiting for the isolated Shuko fixture lock");
      await sleep(100);
    }
  }
}
