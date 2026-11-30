-- The declaration charge established when a Declarer Dispatch is approved. Additive and nullable: no existing row is changed or backfilled.
ALTER TABLE "DeclarerDispatch" ADD COLUMN "declarationAllocation" JSONB;
