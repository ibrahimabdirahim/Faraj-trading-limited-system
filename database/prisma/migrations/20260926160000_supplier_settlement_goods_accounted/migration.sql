-- Supplier Goods Settlement: marks settlements whose stored amounts include the itemized goods'
-- value and whose goods leave Central Stock on approval. Additive; every existing row keeps false,
-- i.e. exactly the behaviour it always had. No data is rewritten.
ALTER TABLE "SupplierGoodsSettlement" ADD COLUMN "goodsAccounted" BOOLEAN NOT NULL DEFAULT false;
