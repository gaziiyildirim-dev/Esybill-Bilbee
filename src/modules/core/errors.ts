/**
 * Kullanıcıya gösterilen hatalar: kod + parametre. Metin arayüzde kullanıcının diline çevrilir (i18n: err.<code>).
 * Param adı "Cents" ile bitiyorsa para olarak biçimlendirilir.
 */
export type ErrParams = Record<string, string | number>;

export class AppError extends Error {
  constructor(public readonly code: string, public readonly params: ErrParams = {}) {
    super(code);
    this.name = "AppError";
  }
}
