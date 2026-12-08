import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Fork test for the Perpl deposit path. Runs the real fundPerpl against the
// REAL exchange and AUSD contracts on a local anvil fork of Monad mainnet.
// Nothing is sent to mainnet: every transaction lands on the local fork.
//
//   anvil --fork-url https://rpc.monad.xyz --chain-id 143 --port 8549 &
//   FORK_RPC_URL=http://127.0.0.1:8549 npx vitest run --config vitest.fork.config.ts
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/fork/**/*.fork.test.ts"],
    testTimeout: 120_000,
    fileParallelism: false,
  },
});
