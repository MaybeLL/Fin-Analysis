#!/usr/bin/env node
// node:sqlite still announces itself as experimental on every run; hide that one warning.
const emitWarning = process.emitWarning;
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  if (!String(warning).includes("SQLite")) Reflect.apply(emitWarning, process, [warning, ...rest]);
}) as typeof process.emitWarning;

// The reader may stop early, as in `fin-analysis news AAPL | head`.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  process.exit(error.code === "EPIPE" ? 0 : 1);
});

const { main } = await import("./cli.js"); // after the filter, because it loads node:sqlite
process.exitCode = await main(process.argv.slice(2));

export {};
