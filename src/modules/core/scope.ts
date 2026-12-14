import { AppError } from "./errors";

/** Depo kapsamı: null = tüm depolar; dizi = yalnızca bu depolar. Servislerde ZORUNLU parametre (unutulursa derleme hatası → fail-open olmaz). */
export type WhScope = readonly string[] | null;

/** DB'deki boş dizi "kısıtsız" demektir. */
export const scopeOf = (ids: readonly string[] | null | undefined): WhScope => (ids && ids.length ? ids : null);
export const warehouseAllowed = (s: WhScope, id: string) => s === null || s.includes(id);
export function assertWarehouse(s: WhScope, id: string): void {
  if (!warehouseAllowed(s, id)) throw new AppError("warehouse_scope");
}

/** Prisma `where` parçası: okuma sorgularını kapsamdaki depolara daraltır (kısıtsızsa boş nesne). */
export const levelScopeWhere = (s: WhScope): { warehouseId?: { in: string[] } } => (s === null ? {} : { warehouseId: { in: [...s] } });
