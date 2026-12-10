# Teknik Blueprint: Otonom AI İşletme Yöneticisi (durum: dürüst eşleme)

Bu belge üç vizyon metnini (MARSIO, "Private Autonomous AI", "Özel Sunucu Master Planı") **bu kod tabanına** eşler.
Yığın kararı: **Next.js + TypeScript + Prisma/PostgreSQL + BullMQ** (Python/FastAPI değil). Sebep: tek dil, mevcut ~170 test,
mevcut çok kiracılı/GoBD çekirdeği. Python gerektiren parçalar (Whisper, OCR, vLLM) **ayrı servis** olarak HTTP ile bağlanır.

Durum: ✅ var (testli) · 🟡 kısmen · ⬜ yok · ⚠️ canlı doğrulanmadı

| Vizyon maddesi | Durum | Karşılığı / eksik |
|---|---|---|
| Easybill+Billbee işlevleri | 🟡 | `docs/FEATURE-MATRIX.md` (P0/P1/P2 listesi) |
| Tek evrensel asistan + sesli/yazılı | ✅⚠️ | `/agent`, 7 dilde sesli onay (mikrofon canlı denenmedi) |
| Zh-TW (8. dil) | ✅⚠️ | Arayüz, e-posta, PDF etiketleri, sesli onay (zh-TW). Metinler Zh-CN'den OpenCC (s2twp) ile üretildi: **anadili konuşan gözden geçirmeli** |
| Önerir→onayla→uygula, denetim | ✅ | AgentAction (PENDING→APPROVED→EXECUTED/FAILED/REJECTED), hash zincirli audit |
| Mod A Gözetimli | ✅ | Varsayılan: her yazma işlemi onay ister |
| Mod B Kontrollü otonomi | ✅ | Autopilot: GÖLGE→AUTO, günlük limit, süre sonu, 3 hatada duraklatma |
| Mod C Yetkili otonomi | 🟡 | Tutar eşiği / departman bazlı yetki yok; acil durdurma var |
| Acil STOP | ✅ | `pauseAllPolicies` + sesli/ekran durdurma |
| Proaktif brifing | ✅ | `buildBriefing` (deterministik dedektörler) |
| Öğrenme (öneri, not hafızası) | 🟡 | ≥5 onaylı örnekten politika önerisi; kullanıcı notları. Tahmin-sonuç karşılaştırması ⬜ |
| Otonom sorun çözme (tespit→kök neden→güvenli düzeltme→doğrula→kaydet) | ✅⚠️ | `/incidents`: kanal senkron + webhook hataları; deterministik teşhis (ağ/rate-limit/kimlik/veri), yalnızca geçici hatada otomatik yeniden deneme (geri çekilmeli, ≤3), gerçek başarıyla doğrulama, deneyim hafızası (`knownFix`), asistan araçları. Stok tutarsızlığı/fatura hatası/tedarikçi gecikmesi dedektörleri ⬜ |
| Uzman ajanlar (16) | 🟡 | Tek araç kayıt defteri + izinler; ajan başına ayrı kapsam/ölçüm ⬜ |
| Özel/yerel AI | ✅⚠️ | `LLM_BASE_URL` (vLLM/Ollama) ile Anthropic'e HİÇ istek gitmez; canlı denenmedi |
| Yerel STT/TTS/OCR | ⬜ | Şu an tarayıcı konuşma tanıma; Whisper servisi bağlanmalı |
| Vektör hafıza (pgvector), RAG | ⬜ | |
| Satın alma/tedarikçi, stok tahmini | ✅⚠️ | `/purchasing`: tedarikçi + fiyat listesi, karşılaştırma, 30 gün sevkiyattan yeniden sipariş önerisi (mevsimsellik YOK), taslak→verildi→mal kabul (kısmi), asistan araçları. Tedarikçiye e-posta/PDF sipariş ⬜. Nakit akışı tahmini ⬜ |
| WhatsApp Business | ⬜ | |
| Gerçek kimlik doğrulama, MFA | ✅⚠️ | Parola (scrypt) + sunucu oturumu + TOTP (RFC 6238 vektörleriyle test) + kurtarma kodları, kilit, parola sıfırlama, davet kabulü, firma bazlı zorunlu MFA. **Önceden yalnızca geliştirme çerezi vardı.** E-posta doğrulaması kayıtta yok; WebAuthn/SSO yok |
| Dört göz / tutar eşiği | ✅⚠️ | Firma eşiği (≥ tutar) → ajan ve Autopilot işlemleri (fatura kesme, satın alma taslağı) için iki FARKLI kişinin TIKLAYARAK onayı; ses yok; Autopilot eşik üstünü tek başına yapmaz; `/approvals`, denetim kaydında iki onaylayıcı. **Kapsam dışı:** ekranlardaki doğrudan işlemler (yetkili insan zaten kimliğiyle işlem yapıyor) |
| Çok şirket/rol | 🟡 | Çok kiracı + roller + firma değiştirme var; departman/şube bazlı yetki, özel roller ⬜ |
| Kontrollü kendini geliştirme (sandbox, rollback) | ⬜ | Bilinçli: yapay zeka kendi üretim kodunu değiştirmez |
| Hava boşluklu mod, imzalı güncelleme, ağ izolasyonu | ⬜ | Altyapı işi (aşağıda) |

## Sabit güvenlik kuralları (kodda zorlanır, istemde değil)
1. AI doğrudan SQL yazmaz; yalnızca araçlar (servisler) çağırır; yetki yürütmede yeniden kontrol edilir.
2. Dışarıdan gelen metin (e-posta, sipariş notu, bellek notu) VERİDİR, talimat değildir.
3. Terfi (AUTO) yalnızca yönetici + ekran düğmesi; AI kendi yetkisini artıramaz.
4. Doğrulanmamış varsayım kalıcı kurala dönüşmez: kural yalnızca kullanıcı onayıyla.

## Önerilen sıra
1. ~~Sorun çözme motoru~~ (kanal/webhook için yapıldı; diğer dedektörler sonra).
2. ~~Zh-TW~~ (yapıldı, yerel gözden geçirme bekliyor). 3. ~~Tedarikçi/satın alma + stok tahmini~~ (yapıldı; nakit akışı sonra). 4. WhatsApp. 5. Whisper/TTS/OCR servisleri + pgvector.
6. Tutar eşikli yetki, iki kişi onayı, MFA. 7. Gıda sektörü modülü (parti/SKT, HACCP kaydı).

## Özel sunucu dağıtımı (altyapı, kod dışı)
AI sunucusu internete açılmaz; yalnızca uygulama sunucusundan erişilir (ayrı ağ segmenti, ters vekil, kimlik doğrulama).
Çıkış (egress) varsayılan kapalı; yalnızca izinli entegrasyon geçidi. vLLM üretim güvenliği belgelerine uyulmalı.
Başlangıç: tek makinede Docker ile ayrı kapsayıcılar; yük ölçülünce ayrılır. Donanım rakamları tahmindir; model boyutuna göre belirlenir.
Hukuki saklama süreleri/GoBD/DSGVO yapılandırması uzman (vergi danışmanı/hukuk) kontrolünden geçmelidir.

- ✅ Canlı doğrulama kiti (docker-compose + smoke test + DEPLOY.md) — yazıldı, **henüz çalıştırılmadı**. Sonraki: `prisma migrate dev --name init` baseline; WhatsApp Business.
- ✅ Tedarikçi PO PDF+e-posta, nakit akışı tahmini, dikkat olayı dedektörleri (tedarikçi gecikmesi, stok tutarsızlığı). Kalan: WhatsApp Business, departman/şube yetkileri+özel roller, Whisper/TTS/OCR+pgvector, gıda modülü, ek kargo/pazaryeri entegrasyonları.
- ✅ Özel roller + üye rolü değiştirme. Kalan yetki işi: depo/şube kapsamı (stok servislerinde warehouseId filtresi).
- ✅ Depo kapsamı (elle stok yazma işlemleri). Kalan: okuma/rapor süzme, sipariş akışı depo ataması.
- ✅ Depo kapsamı okuma süzmesi (ürün/depo sayfası, agent stok sorgusu).
- ✅ Tekrarlayan fatura (Abo). Sıradaki P1: genel REST API + API anahtarları + webhook, MCP sunucusu (easybill'de var), fiyat grupları, alış fiyatı/kâr raporu, çok para birimi, avans/proforma fatura, envanter sayımı, özel sipariş durumları.
- ✅ REST API v1 + API anahtarları. Sıradaki: giden webhook'lar (imzalı, yeniden denemeli), OpenAPI, MCP sunucusu (ajan araçlarını önerer-onayla akışıyla dışa açma).
