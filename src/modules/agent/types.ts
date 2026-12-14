import type { z } from "zod";
import type { Permission, Role } from "../core/rbac";
import type { Storage } from "../core/storage";
import type { EmailSender } from "../email/types";
import type { Key } from "../../i18n/dict/de";

export interface AgentDeps { wormStorage: Storage; emailSender: EmailSender }
export interface AgentCtx { tenantId: string; userId: string; role: Role; perms?: ReadonlySet<Permission>; whScope: import("../core/scope").WhScope; deps: AgentDeps }
export interface PreviewLine { label: Key; value: string }
export interface DoneMsg { key: Key; params: Record<string, string | number> }

/** Ajan aracı. "read": hemen çalışır. "write": yalnızca ÖNERİLİR (AgentAction/PENDING); kullanıcı onaylayınca run() çalışır. */
export interface AgentTool<I = unknown> {
  name: string;
  description: string;
  kind: "read" | "write";
  perm: Permission;
  /** high = geri alınamaz/dışarıya giden işlem (fatura kes, e-posta, hatırlatma): sesli onay varsayılan kapalı. */
  risk?: "normal" | "high";
  schema: z.ZodType<I, z.ZodTypeDef, unknown>;
  /** write araçları: onay kartında gösterilecek özet; doğrulama hatalarını AppError ile fırlatır. */
  preview?(ctx: AgentCtx, input: I): Promise<PreviewLine[]>;
  /** Tutar taşıyan write araçları: dört göz eşiği için işlemin parasal büyüklüğü (cent). */
  amount?(ctx: AgentCtx, input: I): Promise<number>;
  run(ctx: AgentCtx, input: I): Promise<unknown>;
  /** write araçları: başarı mesajı (i18n anahtarı). */
  done?(result: unknown, input: I): DoneMsg;
}
