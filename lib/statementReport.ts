// The application's entry point for the Statement of Account data layer. The implementation lives
// in lib/statementBuilders.ts (no bundler-only marker, so standalone Node scripts can load the SAME
// builders); this file keeps `import "server-only"` so a client component importing statement code
// still fails the build exactly as before. One implementation — this only re-exports it.
import "server-only";

export * from "./statementBuilders";
