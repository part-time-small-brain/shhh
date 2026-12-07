# @shhh/sdk

Hand-written TypeScript client for `programs/pool`, tested against `testdata/vectors.json`: PDAs, instruction builders, account decoders, error codes, the Phoenix account snapshot, and the app-wide v1 transaction policy (compute limit, loaded-data limit, priority fee).

`world.ts` checks transactions for the Predictions sponsor, in the browser before the private account signs and on the server before co-signing: `worldOrderRefusal` (a World `/order` reply and its v1 transaction), `cashSwapRefusal` (a Jupiter USDC ↔ CASH swap, built by `cashSwapTransaction` under the app policy), `predictionsSetup` (the predictions private account's USDC and CASH accounts). Rules: `apps/server/README.md`, Predictions.
