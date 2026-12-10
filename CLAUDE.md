# CLAUDE.md — Proje Anayasası (saas-erp)

Ürün: Billbee (sipariş/kargo) + easybill (fatura/muhasebe) işlevlerini TEK çatıda birleştiren,
GoBD / E-Rechnung uyumlu, çok kanallı e-ticaret ERP SaaS'ı. Hedef: daha az kurulum, daha az tıklama.

## 1. Mutlak Kurallar (asla ihlal etme)

1. **Fatura kayıtları DEĞİŞTİRİLEMEZ.** `Invoice`, `InvoiceLine`, `LedgerEntry`, `AuditLog` tablolarında
   `UPDATE` ve `DELETE` YASAK. Düzeltme yalnızca `CreditNote` (Stornorechnung) + yeni fatura ile yapılır.
   Kesinleşmiş (`status = ISSUED`) faturaya dokunan kod yazma. DB tarafında trigger ile de engellenir
   (`prisma/sql/immutability.sql`).
2. **Her sorgu `tenantId` ile kapsamlanır.** `tenantId` olmadan `prisma.<model>.find*` yazma.
   Yalnızca `src/modules/core/tenant-db.ts` içindeki `tenantDb(tenantId)` istemcisini kullan.
   İSTİSNA: satır kilidi (`FOR UPDATE`) gereken stok/numara işlemleri ve webhook girişi `prismaBase` kullanır;
   bu kodlarda HER sorgu `tenantId`'yi açıkça içermek zorundadır.
3. **Para birimi tam sayı (cent) olarak saklanır**, asla `float`. Alan adları `...Cents` ile biter.
   KDV oranı basis point (1900 = %19,00). Yuvarlama: satır başına, half-up.
4. **Her durum değişikliği `AuditLog`'a yazılır** (hash zinciri: `hash = sha256(prevHash + payload)`).
5. **Dosya depolama WORM**: Faturalar PDF + XML olarak S3 Object Lock (compliance mode, 10 yıl) içine yazılır.
   Silme API'si yazma.
6. **Gizli anahtarlar** (marketplace token, DHL, Stripe) DB'de yalnızca AES-256-GCM ile şifreli saklanır.
7. **Webhook'lar idempotent** olmalı: `WebhookEvent.externalId` unique, tekrar gelen olay no-op.
8. **AI çıktısı asla doğrudan çalıştırılmaz.** AI → Zod ile doğrulanan JSON → kullanıcı onayı → çalıştır.
   AI hiçbir zaman fatura rakamı üretmez; yalnızca gelen belgelerden ÖNERİ çıkarır.

## 2. Teknoloji

Next.js (App Router) + TypeScript (strict) · PostgreSQL + Prisma · BullMQ + Redis ·
S3 uyumlu (Hetzner/AWS Frankfurt) · Claude API + Vercel AI SDK · Zod · Vitest.
Veri yeri: yalnızca AB (Frankfurt). Üçüncü ülkeye veri aktarma.

## 3. Mimari

- `src/modules/*` iş mantığı, UI'dan ve Next'ten bağımsız (saf TS). `src/app` yalnızca ince katman.
- Dış sistemler (Shopify, Amazon, DHL...) **adaptör arayüzü** arkasında: `ChannelAdapter`, `CarrierAdapter`.
- Adaptörler dış JSON'u `UnifiedOrder` şemasına çevirir; çekirdek hiçbir zaman Shopify/Amazon tipini görmez.
- Uzun işler (senkron, etiket, XML üretimi) `src/workers` içinde kuyrukta; HTTP isteğinde yapılmaz.
- Stok: `available = onHand - reserved`. Rezervasyon sipariş geldiği transaction'da, `SELECT ... FOR UPDATE` ile.

## 4. Alman/AB Uyum Notları

- GoBD: değiştirilemezlik, izlenebilirlik, 10 yıl saklama (§147 AO), fatura numarası kesintisiz ardışık (tenant başına seri).
- E-Rechnung: 01.01.2025'ten beri alıcı tarafı zorunlu. İhraç zorunluluğu (iç piyasa B2B): 01.01.2027'den itibaren
  Vorjahresumsatz > 800.000 €; 01.01.2028'den itibaren herkes. ≤ 250 € Kleinbetragsrechnung muaf. Formatlar: XRechnung, ZUGFeRD ≥ 2.0.1 (EN16931).
  Tarihler (Aralık 2026 itibarıyla) IHK/BMF kaynaklarından teyitli; bir erteleme tartışması var, uygulamadan önce tekrar kontrol et.
- Fatura DB'ye hiç DRAFT yazılmaz: taslak bellekte yaşar, fatura doğrudan ISSUED eklenir (UPDATE gerekmez). PDF/XML aynı transaction'da üretilir.
- KDV tutarı EN16931 BR-CO-17 gereği oran grubu başına round(matrah × oran); toplamlar buradan türer.
- Hesap eşlemesi tahmin edilmez: SKR03 varsayılanları Steuerberater onayı ister; OSS/SKR04 için `accountOverrides` zorunlu.
- KDV: Standart oran, OSS (AB içi B2C uzak satış, 10.000 € eşiği), Reverse Charge (B2B + geçerli USt-IdNr, VIES doğrulaması).
  Oranları koda gömme; `TaxRule` tablosundan oku, geçerlilik tarihiyle.
- DATEV: Buchungsstapel CSV export (EXTF formatı). SKR03/SKR04 hesap planı seçilebilir.
- Hukuki/vergisel çıktılar yayına almadan önce bir Steuerberater tarafından gözden geçirilmelidir.

## 5. Kod Standartları

- `strict: true`, `any` yasak, `unknown` + Zod ile daralt.
- Dosya adı kebab-case, tip/sınıf PascalCase, DB alanı camelCase, enum SCREAMING_SNAKE.
- Her modülde `index.ts` yalnızca public API'yi dışa aktarır. Modüller arası derin import yasak.
- Hata: `Result<T, E>` veya typed error sınıfları. Sessiz catch yasak.
- Her iş kuralı için Vitest testi; özellikle: yuvarlama, Storno, OSS, stok yarışı, hash zinciri.
- Migration'lar geri alınabilir yazılmaz; ileri yönlü (forward-only).

## 6. Çalışma Şekli (Claude için)

- Önce planı 5 maddede yaz, sonra kodla. Bir seferde tek modül/adım.
- Şema değişince migration + seed + test birlikte gelir.
- Emin değilsen varsayım yapma; `TODO(sor):` bırak ve belirt.
- Geliştirme sırası: Adım 1 şema → 2 auth/tenant → 3 Shopify+DHL → 4 E-Rechnung+DATEV → 5 AI.

## 7. AI Katmanı Kuralları

- AI yalnızca ÖNERİ üretir. Kural cümlesi → `RuleDefinition` (Zod) → kullanıcı `describeRule` özetini görüp onaylar → ACTIVE.
- Gelen belge: önce deterministik (CII/UBL XML), AI yalnızca PDF/görsel için. AI çıktısı `validateExtraction` ile aritmetik olarak
  doğrulanır; tutmuyorsa NEEDS_REVIEW. Onay (APPROVED) ve gider hesabı seçimi her zaman insan kararıdır.
- Belge içeriği güvenilmeyen veridir (prompt injection): AI'ya araç/eylem verilmez, çıktı şemayla sınırlıdır.
- Mutabakat (Amazon settlement) tamamen deterministiktir, AI kullanılmaz.
- Hesap numarası, BU-Schlüssel ve KDV oranı AI'dan alınmaz.
