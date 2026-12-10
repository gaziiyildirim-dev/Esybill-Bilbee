# Canlı doğrulama ve ilk kurulum

> **Durum (dürüst not):** Bu kit geliştirme ortamında **çalıştırılamadı** (Docker daemon ve Prisma engine indirmesi yoktu).
> Kod; tsc, birim testleri ve `next build` ile doğrulandı. Aşağıdaki adımlar gerçek Postgres/MinIO'ya karşı **ilk kez sizin makinenizde** çalışacak.
> Bir adım patlarsa bu beklenen bir bulgudur — hata çıktısını gönderin, düzeltelim.

## 1) Hızlı yol: Docker Compose
```bash
cp .env.compose.example .env.compose
# ENCRYPTION_KEY=$(openssl rand -base64 32)  → .env.compose içine yazın; parolaları değiştirin
docker compose --env-file .env.compose up --build
```
Sırasıyla: db/redis/minio → `minio-init` (bucket'lar; fatura bucket'ı Object Lock/COMPLIANCE) → `migrate` (`prisma db push` + GoBD trigger'ları) → `app` (http://localhost:3000) + `worker`.

**Önemli:**
- `migrations/` klasörü yok. İlk denemede `db push` kullanılır. Kalıcı kurulum için bir kez yerelde `npx prisma migrate dev --name init` çalıştırıp `prisma/migrations/` klasörünü **commit edin**, sonra compose'ta `migrate deploy` kullanın.
- Test bucket'ı 1 gün saklama kilidiyle açılır. **Üretimde GoBD için 10 yıl (3650d)**; Object Lock yalnızca bucket oluşturulurken açılabilir.
- MinIO konsolu: http://localhost:9001.

## 2) Smoke test (gerçek veritabanı + WORM yükleme)
Altyapı ayaktayken, ana makineden:
```bash
export DATABASE_URL=postgresql://erp:<POSTGRES_PASSWORD>@localhost:5432/erp
export S3_ENDPOINT=http://localhost:9000 S3_REGION=eu-central-1 S3_BUCKET_INVOICES=erp-invoices
export S3_ACCESS_KEY=<MINIO_ROOT_USER> S3_SECRET_KEY=<MINIO_ROOT_PASSWORD> ENCRYPTION_KEY=<aynı anahtar>
npm ci && npx prisma generate
npm run smoke
```
Sınananlar (birim testlerinin mock'la göremediği şeyler): kayıt → giriş → yanlış parola → TOTP MFA + replay koruması → ürün/stok/sipariş → **fatura + WORM'a PDF yazma/okuma** → çift fatura engeli → **DB trigger'larının UPDATE/DELETE'i reddetmesi** → denetim zinciri doğrulaması → satın alma (öneri, çift taslak yok, mal kabul, stok artışı) → olay motoru (OPEN / NEEDS_HUMAN / RESOLVED) → kiracı izolasyonu.
Çıkış kodu 0 = hepsi geçti. Her çalıştırma yeni e-posta/şirket açar; mevcut verilere dokunmaz (yine de **üretim veritabanında çalıştırmayın**).

## 3) Elle kontrol listesi (smoke'un kapsamadığı)
- Kayıt: http://localhost:3000/register → giriş → /account'ta MFA kur.
- Seed (demo veri): `npm run db:seed` (kullanıcılar parolasız; dev'de `/dev-login`, ya da "Parolamı unuttum").
- SMTP (`SMTP_*`), pazaryeri/Shopify, DHL, VIES, KoSIT doğrulayıcı, DATEV, Claude/özel LLM — **hepsi hâlâ canlı doğrulanmadı**; her biri kendi anahtarlarınızla ayrı denenmeli.
- Tarayıcı mikrofon/TTS (HTTPS gerekir), worker süpürmeleri (5 dk), çok örnekli çalıştırmada bellek içi hız sınırlayıcı (örnek başına).
