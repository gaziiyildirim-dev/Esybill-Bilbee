-- GoBD: değiştirilemez tablolar. Prisma migration'dan sonra çalıştırın. Tekrar çalıştırılabilir (idempotent).
-- Not: Invoice için DRAFT -> ISSUED geçişine izin verilir, ISSUED sonrası UPDATE/DELETE yasak.

CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'GoBD: % tablosunda % yasak (düzeltme için Storno kullanın)', TG_TABLE_NAME, TG_OP;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ledger_immutable ON "LedgerEntry";
CREATE TRIGGER ledger_immutable BEFORE UPDATE OR DELETE ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
DROP TRIGGER IF EXISTS audit_immutable ON "AuditLog";
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
DROP TRIGGER IF EXISTS invoice_line_immutable ON "InvoiceLine";
CREATE TRIGGER invoice_line_immutable BEFORE UPDATE OR DELETE ON "InvoiceLine"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE OR REPLACE FUNCTION forbid_issued_invoice_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status = 'ISSUED' THEN
    RAISE EXCEPTION 'GoBD: kesilmiş fatura silinemez';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'ISSUED' THEN
    RAISE EXCEPTION 'GoBD: kesilmiş fatura değiştirilemez';
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS invoice_immutable ON "Invoice";
CREATE TRIGGER invoice_immutable BEFORE UPDATE OR DELETE ON "Invoice"
  FOR EACH ROW EXECUTE FUNCTION forbid_issued_invoice_mutation();
