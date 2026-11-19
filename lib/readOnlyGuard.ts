// Pure rule used by scripts/transportPayableReconciliation.ts (and testable on its own): which Prisma operations a READ-ONLY diagnostic may run.
// Model operations: only reads. Raw SQL: only a plain SELECT / WITH … SELECT / SHOW / EXPLAIN with no write keyword anywhere; $executeRaw* and every other raw/command operation are refused.
const WRITE_MODEL_OP = /^(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|delete|deleteMany|upsert)$/i;
const WRITE_WORDS = /\b(insert|update|delete|truncate|alter|drop|create|grant|revoke|copy|merge|call|do|set|vacuum|reindex|lock|nextval|setval)\b/i;

export function rawSqlText(args: unknown): string {
  if (Array.isArray(args)) return String(args[0] ?? "");
  const a = args as { strings?: unknown; sql?: unknown; text?: unknown } | null;
  if (a && Array.isArray(a.strings)) return a.strings.join(" ");
  if (a && typeof a.sql === "string") return a.sql;
  if (a && typeof a.text === "string") return a.text;
  return "";
}

// Returns null when the operation is allowed, otherwise the reason it is refused.
export function readOnlyViolation(operation: string, args: unknown): string | null {
  if (WRITE_MODEL_OP.test(operation)) return `write operation ${operation}`;
  if (operation === "$queryRaw" || operation === "$queryRawUnsafe") {
    const sql = rawSqlText(args).trim();
    if (!/^(select|with|show|explain)\b/i.test(sql)) return "raw SQL that is not a plain SELECT";
    if (WRITE_WORDS.test(sql.replace(/'[^']*'/g, "''"))) return "raw SQL containing a write keyword";
    return null;
  }
  if (operation.startsWith("$")) return `raw / command operation ${operation}`;
  return null;
}
