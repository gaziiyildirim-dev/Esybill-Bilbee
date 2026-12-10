# saas-erp

Billbee + easybill işlevlerini tek çatıda birleştiren, GoBD / E-Rechnung uyumlu çok kanallı ERP.

## Hızlı başlangıç (geliştirme)
```bash
npm i && npx prisma generate && npx prisma migrate dev && npm run db:immutability
npm run db:seed          # demo şirket, ürünler, 5 senaryolu sipariş
npm run dev              # http://localhost:3000  → /dev-login ile giriş
npm run worker           # ayrı terminal: kuyruk işçileri (Redis gerekir)
```
Giriş şu an çerez tabanlı geliştirme girişidir (`src/lib/auth.ts`). **Üretimden önce Auth.js / Supabase Auth ile değiştirin.**
Steuerberater görünümü: `/dev-login?as=dev-steuerberater`.

## Kurulum
```bash
cp .env.example .env            # değerleri doldurun
npm i
npx prisma generate && npx prisma migrate dev
npm run db:immutability         # GoBD tetikleyicileri
npx tsc --noEmit && npm test
```

## Durum
| Adım | Kapsam | Durum |
|---|---|---|
| 1 | Şema, CLAUDE.md, çekirdek | kod + test |
| 2 | Auth, tenant, davet, Stripe planları | kod + test |
| 3 | Shopify + DHL uçtan uca | kod + test (canlı denenmedi) |
| 4 | E-Rechnung, Storno, WORM, DATEV | kod + test (KoSIT doğrulaması bekliyor) |
| 5 | AI: kural, gelen belge, mutabakat | kod + test (canlı API denenmedi) |
| 6 | Arayüz (Next.js) | derlenir (`next build` geçti), çalışma zamanında denenmedi |
| 7 | 7 dil (de, en, tr, zh, ar [RTL], ru, es), dil seçici, hata kodları, kurulum sihirbazı | kod + test (çeviriler makine çevirisi; ana dil konuşurlarınca gözden geçirilmeli) |

## Yayından önce zorunlu
- `prisma generate` + `tsc` + testler (yerelde)
- XML'i KoSIT ile doğrula (`docs/XRECHNUNG-VALIDATION.md`)
- DHL sandbox, Shopify test mağazası, Amazon gerçek settlement raporu ile deneme
- Steuerberater: hesap eşlemesi (SKR03), BU-Schlüssel, DATEV test içe aktarımı, OSS hesapları
- E-Rechnung ihraç zorunluluğu takvimi (1.1.2027 / 1.1.2028) güncel durumunu kontrol et
| 8 | P0 işlevleri: e-posta, teklif/AB/irsaliye, iade+kısmi Storno, banka eşleştirme, Mahnwesen, WooCommerce/Amazon/eBay, manuel kargo+CSV, toplama listesi, müşteriler | kod + test (canlı API/SMTP denenmedi) — ayrıntı: `docs/FEATURE-MATRIX.md` |

## KI-Assistent (/agent)
Klasik ekranların (Billbee/easybill tarzı) ÜSTÜNE eklenen bir katman: yazarak veya konuşarak sorular sorulur, işlemler istenir. Aynı servisleri çağırır; yeni bir yetki yolu yoktur.
- **Okuma araçları** (sipariş arama/detay, müşteri, stok, açık alacaklar, ciro) anında çalışır.
- **Yazma araçları** (etiket, belge, FATURA KES, e-posta, paketlendi, stok girişi/transfer, hatırlatma) ASLA doğrudan çalışmaz: ajan yalnızca öneri oluşturur (AgentAction/PENDING, 10 dk geçerli). Onay kartı özeti sunucu verisinden üretilir (modelin metninden değil). Onay/red: buton veya sesli "evet/hayır" (7 dil, yalnızca tam eşleşen kısa ifade). Geri alınamaz işlemler (fatura, e-posta, hatırlatma) için sesli onay varsayılan KAPALI; kullanıcı ayrıca açar.
- Her onay/red/sonuç denetim kaydına yazılır; yetki çalıştırma anında yeniden denetlenir; çift çalışma atomik talep ile engellenir; kullanıcı başına 5 dk'da 20 istek sınırı.
- Ayar: `ANTHROPIC_API_KEY`, `AI_MODEL_AGENT`. Ses: tarayıcının Web Speech API'si (Chrome/Edge/Safari). **KVKK/DSGVO notu:** Chrome'da ses tanıma sesi tarayıcı sağlayıcısının sunucularına gönderebilir; kurumsal kullanımda bilgilendirme/onay ekleyin.
- CANLI DENENMEDİ: gerçek Claude API ve tarayıcı mikrofonu; mantık birim testlerle (sahte model) doğrulandı.

## Diller
`src/i18n/dict/*.ts` (anahtar kaynağı `de.ts`; test tüm dillerde anahtar/yer tutucu eşitliğini zorlar). Kullanıcıya görünen hatalar `AppError(kod, parametre)` ile fırlatılır, arayüzde `err.<kod>` ile çevrilir. Yeni dil: `config.ts` + yeni sözlük.

## Eksik işlevler (Billbee/easybill karşılaştırması)
`docs/FEATURE-MATRIX.md` — P0/P1/P2 yol haritası.


## Autopilot, öğrenme, brifing, özel model
- `/agent/autopilot`: tekrarlayan onayladığınız işlemler için politika önerilir; politika **GÖLGE** modda başlar (yalnızca öneri), yönetici ekrandan AUTO'ya terfi ettirir (≥3 / yüksek riskte ≥10 onay). Günlük limit, süre sonu, 3 hatada otomatik duraklatma, "Hepsini durdur".
- Brifing: gecikmiş fatura, bekleyen sipariş, düşük stok vb. (deterministik), sesli okuma.
- Özel model: `LLM_BASE_URL` (OpenAI uyumlu, vLLM/Ollama) tanımlıysa Anthropic'e hiç istek gitmez. Canlı doğrulanmadı.
- Yeni tablolar için `prisma migrate` gerekir (AgentAction, AgentPolicy, AgentPolicyRun, AgentMemory).
- Vizyon eşlemesi ve sıradaki işler: `docs/BLUEPRINT.md`.

## Sorun çözme (/incidents)
Worker her 5 dakikada başarısız kanal senkronlarını ve işlenmemiş webhook olaylarını tespit eder. Geçici hatalarda (ağ, rate-limit) bekleme süresiyle en fazla 3 kez kendisi dener; kimlik/veri hatalarında hiçbir şeyi kendisi değiştirmez ("Sizin ilginiz gerekli"). Çözüm yalnızca gerçek bir başarılı çalışmayla "doğrulandı" sayılır. Hata mesajlarındaki token/e-posta/URL parametreleri kayda yazılmadan temizlenir. Yeni tablo `Incident` için `prisma migrate` gerekir. Canlı ortamda denenmedi (testler sahte bağdaştırıcılarla).

## Diller (8)
de, en, tr, zh (简体), tw (繁體, zh-TW), ar (RTL), ru, es. Yeni anahtar eklerken `python3 scripts/add_keys.py keys.json`: `tw` metni `zh`'den OpenCC ile otomatik türetilir (`pip install opencc-python-reimplemented`). Zh-TW çevirisi makine dönüşümüdür; yayından önce anadili konuşan biri gözden geçirmeli. PDF'lerde Noto Sans SC kullanılır (Geleneksel karakterlerin tamamı kapsanıyor; glif biçimleri SC tarzıdır).

## Satın alma (/purchasing)
Tedarikçiler, net alış fiyatları (asgari miktar, teslim süresi), tedarikçi karşılaştırma, yeniden sipariş önerisi (son 30 gün sevkiyat, teslim süresi, 7 gün güvenlik stoku; taslak/verilmiş siparişler "yolda" sayılır), taslak → verildi → kısmi/tam mal kabul (stok + hareket + denetim aynı işlemde). Tahmin basit ortalamadır: mevsimsellik/kampanya yok. Sipariş tedarikçiye otomatik GÖNDERİLMEZ. Yeni tablolar: Supplier, SupplierProduct, PurchaseOrder, PurchaseItem (`prisma migrate`).

## Giriş ve güvenlik (/login, /account)
Önceki sürümlerde yalnızca geliştirme çerezi (`/dev-login`) vardı; artık gerçek hesaplar var: e-posta + parola (scrypt, ≥10 karakter), sunucu tarafı oturum (çerezde ham token, DB'de sha256, 14 gün / 24 saat boşta), 5 hatalı denemede 15 dk kilit, parola sıfırlama (1 saat, tek kullanım), davet bağlantısı (`/invite/<token>`), TOTP iki adımlı doğrulama (+8 tek kullanımlık kurtarma kodu), yönetici "tüm üyeler için zorunlu MFA". `/dev-login` üretimde varsayılan KAPALI.
Bilinen sınırlar: kayıtta e-posta doğrulaması yok (ön-kayıt riskine karşı davet kabulü doğrulanmamış hesabı sahibine devreder); hız sınırlayıcı bellek içi ve instance başına (çoklu instance'ta Redis gerekir); `X-Forwarded-For` yalnızca güvenilir ters vekil arkasında doğrudur; WebAuthn/passkey ve SSO yok; canlı SMTP/tarayıcıda denenmedi. Mevcut seed kullanıcılarının parolası yoktur: dev-login kullanın veya "Parolamı unuttum" ile belirleyin. Yeni alanlar/tablolar: User alanları, Session, PasswordReset, Tenant.requireMfa (`prisma migrate`).

## Dört göz (iki kişi onayı) – /approvals
`/account` → "Vier-Augen-Prinzip ab Betrag": tutarı eşiğe eşit/üstü ajan işlemleri (şimdilik fatura kesme ve satın alma taslakları) iki farklı yetkili kullanıcı tarafından tıklayarak onaylanmalıdır (ses onayı reddedilir). İlk onay işlemi çalıştırmaz; ikinci kişi çalıştırır; denetim kaydında iki onaylayıcı yazılır. Autopilot (AUTO) eşik üstü tutarı kendi başına yapmaz, ikinci onaya bırakır. Tutar hesaplanamazsa güvenli taraf: ikinci onay istenir. En az iki "fatura yetkili" üye yoksa eşik kaydedilemez. Ekranlardaki doğrudan işlemler bu kuralın dışındadır. Yeni alanlar: AgentAction (amountCents, needsSecond, firstApproverId, firstApprovedAt), Tenant.fourEyesCents (`prisma migrate`).

## Canlı doğrulama kiti (Docker Compose + smoke test)
`docker-compose.yml` (Postgres 16, Redis 7, MinIO Object-Lock/WORM, app, worker), `Dockerfile`, `.env.compose.example`, `scripts/smoke.ts` (`npm run smoke`) ve `docs/DEPLOY.md`.
**Bu kit geliştirme ortamında çalıştırılmadı** (Docker/Prisma engine yok); ilk çalıştırma sizin makinenizde olacak. Ayrıntı: docs/DEPLOY.md.
