import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const [major] = process.versions.node.split(".").map(Number);
if (major! < 22)
  throw new Error(
    `Warden needs Node 22 or newer; this is ${process.version}. Run \`nvm use\`.`,
  );

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    env: {
      // Test-only key for exercising the same encrypted approval storage used
      // in production. It never protects real data.
      WARDEN_ENCRYPTION_KEY:
        "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    },
    exclude: ["tests/e2e/**", "node_modules/**"],
  },
});
