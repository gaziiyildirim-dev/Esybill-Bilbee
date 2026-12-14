# Billbee + easybill fonksiyon karşılaştırması ve yol haritası

Araştırma tarihi: 2 Aralık 2026. Kaynaklar belgenin sonunda. **[?]** = kaynaklarda doğrulanamadı; deneme hesabında kontrol edilmeli.
Resmî fiyat/özellik sayfalarının bir kısmına erişilemedi; üçüncü taraf kaynaklara dayanan satırlar işaretlidir.

> **Not:** Bölüm 1–10'daki "Bizde" sütunu araştırma anındaki (2 Aralık) ilk durumdur; birçok ❌ sonradan yapıldı. **Güncel durum için sayfanın sonundaki yol haritası bölümüne ve en alttaki eklenen maddelere bakın.**

Durum: ✅ var · 🟡 kısmen / kodda var, bağlı değil · ❌ yok

## 1. Sipariş yönetimi
| Fonksiyon | Billbee | easybill | Bizde |
|---|---|---|---|
| Çok kanaldan sipariş alma, tek liste | ✅ | ✅ (Connect) | 🟡 yalnızca Shopify |
| Durumu kanala geri yazma + takip no | ✅ | ✅ | 🟡 kodda TODO |
| Özel durumlar + renk | ✅ | – | ❌ |
| Sipariş bölme / birleştirme / ekleme | ✅ | – | ❌ |
| Elle sipariş oluşturma | ✅ | ✅ | ❌ |
| Etiketler (tag) + etikete bağlı otomasyon | ✅ | ✅ (Connect) | 🟡 etiket var, filtre/UI yok |
| Arama, filtre | ✅ (zayıf) | ✅ (zayıf) | 🟡 sadece durum filtresi |
| Toplu işlem | ✅ | sınırlı | ✅ (etiket+fatura) |
| CSV içe/dışa aktarım | ✅ | ✅ | ❌ |
| Dijital ürün siparişi + otomatik teslim | ✅ | – | ❌ |
| Sipariş/pick listesi raporu | ✅ | – | ❌ |

## 2. Ürün / katalog
| Fonksiyon | Billbee | easybill | Bizde |
|---|---|---|---|
| Ürün kataloğu, kategoriler | ✅ | ✅ | 🟡 kategori yok |
| Varyant / ana ürün | ✅ (sınırlı) | – | ❌ |
| Set / ürün ağacı (Stückliste), stok otomatik hesap | ✅ | [?] | ❌ |
| Müşteri grubuna fiyat grupları | ✅ | ✅ (10 grup) | ❌ |
| Alış fiyatı + brüt kâr | [?] | ✅ | ❌ |
| Seri numarası / kod listeleri | ✅ | ✅ | ❌ |
| Barkod / EAN etiketi | ✅ | – | 🟡 EAN alanı var, etiket yok |
| Çok dilli ürün metni | [?] | ❌ (şikâyet) | ❌ |
| CSV içe/dışa aktarım, kanala senkron | ✅ | ✅ | ❌ |

## 3. Stok / depo
| Fonksiyon | Billbee | easybill | Bizde |
|---|---|---|---|
| Çok depo, depolar arası hareket | ✅ | – | 🟡 şema var, UI yok |
| Rezervasyon, aşırı satış koruması | ✅ | – | ✅ (uyarılı) |
| Kanallara stok senkronu | ✅ | – | 🟡 kodda TODO |
| Stok geçmişi | [?] | – | 🟡 hareket tablosu var, ekran yok |
| Minimum stok uyarısı, menzil (gün) hesabı | ✅ | ✅ (e-posta) | ❌ |
| Envanter sayımı | ✅ | – | ❌ |
| Mal kabul, tedarikçi, satın alma siparişi | zayıf / VentoryOne | ✅ (sipariş belgesi) | ❌ |
| Amazon FBA / Pan-EU | ✅ | – | ❌ |

## 4. Kargo
| Fonksiyon | Billbee | easybill | Bizde |
|---|---|---|---|
| DHL | ✅ | ✅ | ✅ (canlı denenmedi) |
| Deutsche Post, DPD, GLS, Hermes, UPS, DHL Express | ✅ | ✅ (DHL, DP, DPD, GLS, Hermes) | ❌ (Hermes/DPD arayüzü var) |
| Toplu etiket | ✅ | – | ✅ |
| Gümrük belgesi (CN22/CN23) | [?] | proforma | ✅ DHL için |
| Takip e-postası müşteriye | ✅ | ✅ (PAQATO) | ❌ (e-posta bağlı değil) |
| İade etiketi / iade fişi | ✅ | – | ❌ |
| Paketleme tipleri (ölçü/ağırlık, kurala bağlı) | ✅ | – | ❌ |
| Paket istasyonu, barkodla sipariş aç | ✅ | – | ❌ |
| Toplama (pick) ve paketleme listesi | ✅ | – | ❌ |
| Otomatik etiket yazdırma (cloud print) | ✅ | – | ❌ |
| Kargo kuralları / profilleri | ✅ | – | 🟡 AI kural motoru var |
| Fulfillment sağlayıcıları (66 entegrasyon) | ✅ | – | ❌ |

## 5. Belgeler
| Fonksiyon | Billbee | easybill | Bizde |
|---|---|---|---|
| Fatura | ✅ | ✅ | ✅ |
| Alacak dekontu / Storno, kısmi Storno | ✅ | ✅ | ✅ tam; ❌ kısmi |
| Teklif (Angebot) | ✅ | ✅ | ❌ |
| Sipariş onayı (Auftragsbestätigung) | ✅ | ✅ | ❌ |
| İrsaliye (Lieferschein) | ✅ | ✅ | ❌ |
| Proforma fatura | – | ✅ | ❌ |
| Kısmi / avans / kesin fatura | – | ✅ (avans [?]) | ❌ |
| Tekrarlayan fatura (abonelik) | [?] | ✅ (Pro+) | ❌ |
| Hatırlatma / Mahnwesen (kademeli, ücretli, otomatik) | kural ile | ✅ (Premium) | ❌ |
| Alacak tahsilat devri (mediaFinanz) | – | ✅ | ❌ |
| Düzen editörü (logo, font, blok) | ✅ | ✅ | ❌ (sabit PDF) |
| Numara aralıkları (belge türü / mağaza başına) | ✅ | ✅ | 🟡 sabit seri |
| Çok dilli + çok para birimli belgeler | ✅ | ✅ | ❌ (belge her zaman Almanca, EUR) |
| ZUGFeRD | ✅ | ✅ | 🟡 üretim hazır, PDF/A-3 gömme eksik |
| XRechnung | [?] | ✅ | ✅ (KoSIT doğrulaması bekliyor) |
| E-Rechnung alma + okuma | – | ✅ | ✅ (CII/UBL deterministik) |
| Ücretsiz e-fatura doğrulayıcı | – | ✅ | ❌ |
| Peppol gönderimi | – | [?] | ❌ |
| Serbest mektup şablonları | – | ✅ | ❌ |
| E-posta ile gönderim (kendi marka/sunucu), posta, faks | ✅ (e-posta) | ✅ hepsi | ❌ (e-posta bağlı değil) |
| Müşteri portalı | ✅ | ❌ | ❌ |
| Marketplace'e fatura yükleme (Amazon/eBay) | ✅ | ✅ (VCS) | ❌ |
| GoBD arşiv, değiştirilemezlik | iddia | ✅ (arşiv ücretli) | ✅ (WORM, hash zinciri) |

## 6. Otomasyon
| Fonksiyon | Billbee | easybill | Bizde |
|---|---|---|---|
| Kural motoru (tetik/koşul/eylem) | ✅ (karmaşık) | Premium dunning kuralı | ✅ doğal dille |
| Gecikmeli / olay tetikli kural | ✅ | ✅ | ❌ |
| Eylem zinciri | ✅ | – | 🟡 çok eylem var, zincir/dallanma yok |
| E-posta şablonları + yer tutucular | ✅ | ✅ | ❌ |
| Make / Zapier / n8n | API | ✅ Make, Zapier | ❌ |

## 7. Kanal ve entegrasyonlar
- Billbee (150+): Shopify, WooCommerce, Shopware, Gambio, Jimdo, ePages, TikTok Shop, Magento, Amazon, eBay, Etsy, Kaufland, OTTO Market, Avocadostore, Wish, hood.de, Wix · PayPal, Amazon Pay, Klarna, Stripe, Shopify Payments, Mollie, finAPI · DATEV, Lexware Office, sevDesk, BuchhaltungsButler, Amainvoice, PayJoe · DHL/DP/DPD/GLS/Hermes/UPS/shipcloud + fulfillment.
- easybill (Connect, 50+): Shopify, WooCommerce, Wix, Shopware, Smartstore, TikTok Shop, Gambio, ePages, Magento, Ecwid, OpenCart, Lightspeed · Amazon, eBay, Kaufland, Otto, Temu, bol.com, ManoMano, Mirakl, Octopia · Mollie, DATEV, Lexware Office, Taxdoo, mediaFinanz · Dropbox/Google Drive/OneDrive/WebDAV yedek.
- **Bizde:** yalnızca Shopify (+DHL). **En büyük açık budur.**

## 8. Ödeme ve muhasebe
| Fonksiyon | Billbee | easybill | Bizde |
|---|---|---|---|
| Ödeme içe aktarma + siparişle eşleştirme | ✅ (PayPal, Stripe, Mollie…) | ✅ (banka) | ❌ |
| Banka bağlantısı (finAPI) / MT940 | ✅ | ✅ | ❌ |
| SEPA tahsilat, ödeme linki (Mollie) | – | ✅ | ❌ |
| Kassenbuch / POS | – | [?] yok | ❌ |
| DATEV Buchungsstapel + Rechnungsdatenservice | ✅ | ✅ | 🟡 ilk 14 sütun, servis yok |
| Steuerberater erişimi | [?] | ✅ ücretsiz | ✅ salt-okunur rol |
| OSS, ters ibraz, VIES | ✅ | ✅ | ✅ |
| Amazon KDV raporları (VCS) | ✅ | ✅ | ❌ |
| Marj vergilendirmesi (Differenzbesteuerung) | ❌ (şikâyet) | ✅ (marj şeması [?]) | ❌ |
| Gelen fatura OCR + hesap önerisi | – | ✅ (AI) | ✅ |
| Marketplace komisyon mutabakatı (settlement) | kısmen | – | ✅ Amazon |
| Zaman takibi, proje, görev | – | ✅ (Premium) | ❌ |

## 9. İade (Retoure)
Billbee: iade etiketi, iade fişi, Storno (kısmi dahil), iade → stok geri alma tek ekranda, iade portalı entegrasyonu (8returns).
easybill: Amazon iade ve alacak dekontları. **Bizde:** Storno var; iade akışı, kısmi Storno, stok iadesi ekranı ❌.

## 10. Platform
| Fonksiyon | Billbee | easybill | Bizde |
|---|---|---|---|
| REST API + webhook | ✅ (2 istek/sn) | ✅ (dakikada 10/60, Pro+) | ❌ |
| Kullanıcı rolleri | kişi bazlı izin | roller + kişisel API anahtarı | ✅ 4 rol |
| İki faktörlü giriş | [?] | ✅ | ❌ (giriş sağlayıcıya bağlı) |
| Çok firma (Mandant) | [?] | [?] | 🟡 mimari çok kiracılı, firma değiştirici UI yok |
| Mobil uygulama | ❌ | ❌ | ❌ (PWA önerilir) |
| Arayüz dilleri | DE, EN [?] | [?] | **7 dil (bu turda)** |
| Barındırma | [?] | Almanya/AB | AB (Frankfurt) hedefi |
| Halka açık yol haritası / oylama | ✅ | – | ❌ |

## 11. Fiyat modeli (rakip zaaflarımız için fırsat)
- **Billbee:** sipariş sayısına göre; aylık minimum yaklaşık 9 € (sıfır siparişte bile). Sayıma sipariş, fatura, alacak dekontu ve Storno dahil. 200+ siparişte "Growth" (VentoryOne, Replyco ücretsiz). Üçüncü taraf tablosu (doğrulanmadı): 100 sipariş ≈ 36 €, 500 ≈ 79 €, 1.000 ≈ 107 €.
- **easybill:** plan + belge kotası; aşımda belge başı 0,29 €; **arşiv ücreti** (saklanan belge sayısına göre ek), SEPA ödemesi başına 0,29 €, ek kullanıcı 5 €. Free 3 kişi/belge limiti, Starter 12 €, Pro 39 €, Premium 45 € (500 belgede; hacimle artar). Tekrarlayan fatura Pro+, otomatik Mahnwesen ve zaman takibi Premium.
- **Bizim konumumuz:** sabit paket, sipariş/belge başı ek ücret yok, arşiv ve E-Rechnung dahil, Steuerberater ücretsiz. (Fiyatlar karar bekliyor.)

## 12. Kullanıcı şikâyetleri → bizim tasarım kuralımız
| Şikâyet (kaynak) | Bizim cevap |
|---|---|
| Menüler karmaşık, filtreler zor (Billbee, easybill) | Az ekran, tek tık akışları, kurulum listesi |
| Kural motoru öğrenmesi zor (Billbee) | Düz cümleyle kural + onay özeti ✅ |
| İki sistem, çift abonelik | Tek sistem ✅ |
| Fiyat artışı, minimum ücret, belge başı ücret | Sabit paket |
| Raporlar zayıf, Excel'e aktarılıyor (Billbee) | Raporlar + CSV dışa aktarım (yol haritası) |
| Mobil uygulama yok (ikisi) | Mobil uyumlu arayüz / PWA (yol haritası) |
| Toplu düzenleme/filtre zayıf (easybill) | Gelişmiş filtre + toplu eylem |
| Varyant/mal kabul zayıf (Billbee) | Varyant + mal kabul (P1) |
| Banka eşleştirme güvenilmez (easybill, tek rapor) | Eşleştirmede her zaman insan onayı seçeneği |
| İptal zor, otomatik yenileme (easybill) | Tek tık iptal |

---

## Yol haritası (öncelik sırasına göre)

**P0 — "Billbee/easybill'in yerine geçebilirim" eşiği** (durum: ✅ kod+test, 🟡 kısmi, ⬜ yok)
1. 🟡 Kanallar: WooCommerce (webhook), Amazon (SP-API poll), eBay (poll), Shopware 6 (Admin API poll) — mapper+adaptör+test var, canlı hesapla DENENMEDİ; takip no/stok geri yazma Shopify/Woo/eBay'de var (Amazon ve Shopware'de YOK) → Etsy, Kaufland, OTTO ⬜
2. 🟡 Kargo: DPD/GLS/Hermes/DP için API entegrasyonu YOK; yerine manuel takip no + etiket PDF yükleme + takip e-postası + portal CSV dışa aktarımı ✅ (API partner sözleşmesi/doğrulaması gerekir)
3. ✅ (SMTP; 7 dilli şablonlar; canlı SMTP denenmedi) E-posta altyapısı + şablonlar + takip e-postası + fatura e-postası
4. ✅ Belgeler: Teklif, Sipariş onayı, İrsaliye 7 dilde PDF ✅ (Noto yazı tipleri; dil = alıcı ülkesi, yoksa mağaza dili; Arapça için sayfa düzeni LTR kalır, RTL sıralama yalnız metin içinde); fatura PDF'i Almanca (yasal), Unicode isim/adres sorunsuz ✅; numara aralığı (önek + sayaç yalnız artırılabilir, denetim kaydı) ve PDF düzeni (logo/vurgu rengi/alt bilgi) ✅; serbest metin blokları ve çoklu şablon ⬜
5. ✅ İade akışı + kısmi Storno + stok iadesi
6. ✅ Toplama listesi, sipariş arama, paket istasyonu, sipariş etiketleri (elle ekle/kaldır, filtre; kurallar da etiket ekler) ✅; özel sipariş durumları ⬜
7. 🟡 Ödeme eşleştirme: banka CSV + CAMT.053 + MT940 + PayPal/Stripe/Mollie CSV dışa aktarımları ✅ (başlık otomatik algılanır); finAPI/Stripe/Mollie canlı API ⬜
8. ✅ Mahnwesen: 3 kademe, ücret + faiz, günlük otomatik çalışma (08:00 Berlin, ayarlanabilir) ✅ (canlı doğrulanmadı)
9. ✅ Stok: minimum stok uyarısı, kanallara geri yazma, çok depo (depo ekranı, standart depo, depolar arası transfer) ✅; siparişler yalnız standart depodan karşılanır, depo bazlı otomatik seçim ⬜
10. ✅ Müşteri ekranı + CSV dışa/içe aktarım (e-postaya göre mükerrer atlama), set (Stückliste, tek seviye) ve ürün varyantı (tek seviye, her varyant kendi SKU/stok) ✅; varyant matrisi/toplu oluşturma ⬜

**Yapay zekâ ajanı** ✅ (v1): sohbet + sesli komut (7 dil) + sesli yanıt; 6 okuma + 8 onaylı yazma aracı; öner→onayla→uygula, denetim izi, rol bazlı araç görünürlüğü. ⬜ Sıradakiler: belge okuma/ön muhasebe ajanı (gelen fatura), ödeme eşleştirme önerileri, iade e-postası ajanı, MCP sunucusu (Claude/ChatGPT'den bağlanma), proaktif uyarılar, kural kurma aracı.

**P1**
Tekrarlayan fatura, avans/kısmi fatura, proforma, fiyat grupları, alış fiyatı/kâr raporu, çok dilli ve çok para birimli belge, SEPA tahsilat, ödeme linki, raporlar, gecikmeli/olay tetikli kural, envanter sayımı, tedarikçi + satın alma, API + webhook, Amazon FBA/Pan-EU, ZUGFeRD PDF/A-3 gömme, DATEV tam sütun + Rechnungsdatenservice, müşteri portalı.

**P2**
Zaman takibi/proje/görev, dijital ürün, seri numarası, Peppol, TikTok/Temu/bol/Mirakl, POS/Kasse, fax/mektup gönderimi, bulut yedek, Make/Zapier, marj vergilendirmesi (§25a), fulfillment sağlayıcıları, WEEE/ambalaj raporu.

## Doğrulanması gereken noktalar (deneme hesabıyla)
Billbee: XRechnung desteği, tekrarlayan fatura, webhook, Mandanten, arayüz dilleri, rol modeli. easybill: Peppol, müşteri portalı, Kassenbuch, çok firma, arayüz dilleri, Billbee bağlantısı, avans fatura, güncel Free/Starter belge limitleri.

## Kaynaklar
Billbee: billbee.io/en (solutions, features, pricing, integrations), trusted.de/billbee-kosten, omr.com (Billbee yorumları), capterra.com.de/reviews/187321/billbee, uk.trustpilot.com/review/billbee.io, datev.de marketplace.
easybill: easybill.de/en (features, pricing, e-invoice-validator, automated-payment-matching, ecommerce/onlineshop, api-for-developers), Preis-Leistungsverzeichnis (PDF, 2025), support.easybill.de (Mahnwesen), omr.com ve experte.de yorumları, l-iz.de, datev.de marketplace.
- Autopilot/öğrenme/brifing/özel model eklendi (bkz. docs/BLUEPRINT.md)
- Sorun çözme motoru (/incidents): kanal senkron + webhook, güvenli otomatik yeniden deneme, doğrulama
- Zh-TW (8. dil): arayüz, e-posta, PDF, ses (yerel gözden geçirme gerekli)
- Satın alma/tedarikçi + yeniden sipariş önerisi (/purchasing); tedarikçiye PDF'li sipariş e-postası (SMTP canlı doğrulanmadı)
- Nakit akışı tahmini, 13 hafta, göreli (/cashflow): açık faturalar + tarihsel gecikme, açık PO'lar; banka bakiyesi yok, varsayımlar sayfada
- Dikkat olayları: geciken tedarikçi teslimatı, negatif/tutarsız stok → NEEDS_HUMAN; durum düzelince otomatik kapanır
- Gerçek kimlik doğrulama: parola, oturum, TOTP MFA, sıfırlama, davet kabulü, zorunlu MFA (/login, /account)
- Dört göz / tutar eşiği (ajan+Autopilot) ve /approvals

- Özel roller (Ayarlar → Ekip): yetki seçerek rol oluştur, üyeye ata/değiştir; fail-closed (`Role.CUSTOM` sabit yetkisiz), team/billing devredilemez, ADMIN ataması yalnızca OWNER, yükseltme koruması, dört-göz kilidi korunur, tüm değişiklikler denetim zincirinde. Depo kapsamı: üye başına depo listesi (boş = hepsi); kapsam dışı depoda **elle** mal kabul/transfer/PO teslim alma (UI, agent, otopilot) reddedilir; servislerde zorunlu parametre olduğundan unutulursa derleme hatası verir. Okuma da süzülür: ürün sayfası stok toplamları, depo sayfası ve agent `stock_status` yalnızca kapsamdaki depoları gösterir. **Kapsam dışı:** sipariş akışındaki otomatik rezerve/sevk, satın alma önerileri, ana sayfa sayaçları ve dışa aktarımlar şirket geneli kalır; departman kavramı yok.
- Tekrarlayan fatura / Abo (/recurring): aylık/üç aylık/yıllık şablon; vadesinde normal numaralı fatura (elle sipariş → standart fatura akışı, GoBD), isteğe bağlı e-posta; günlük 06:00 (Berlin); idempotent (aynı dönem iki kez fatura kesmez), 3 hatada duraklar, kaçırılan dönemlerden en fazla 3'ü üretilir (gerisi denetimde 'skip' olarak görünür). Canlı doğrulanmadı.
- Genel REST API v1 + API anahtarları (docs/API.md): orders/customers/invoices/products okuma, ürün upsert, stok girişi; kapsamlı, iptal edilebilir, özet saklı anahtarlar, hız sınırı (örnek başına). Webhook ve OpenAPI yok. Canlı doğrulanmadı.

- Giden webhook'lar (Make/Zapier): imzalı (HMAC-SHA256), yeniden denemeli, SSRF korumalı; olaylar order.created, invoice.issued. Canlı doğrulanmadı.
- OpenAPI 3.1 (/api/v1/openapi.json) ve MCP sunucusu (/api/mcp): okuma + yalnızca öneri; onay ERP'de insanda. Canlı doğrulanmadı.
- Fiyat grupları (yüzde indirim + adet kademeli/sabit fiyat), elle sipariş girişi (fiyat sunucuda hesaplanır), ürün maliyeti ve marj/katkı payı raporu (/pricing, /orders/new, /margin; ajan aracı margin_summary). Fiyatlar BRÜT; elle siparişte KDV oranı ürün vergi sınıfından (OSS/yurtdışı oranı yok). Canlı doğrulanmadı.
- Envanter sayımı (/inventory): depo başına tek açık sayım, beklenen stok anlık görüntüsü, yalnızca sayılan satırlar uygulanır (mutlak stok, ADJUST hareketi, denetim kaydı, kanal stok güncellemesi), drift uyarısı; depo kapsamı uygulanır. Özel sipariş durumları (Ayarlar → tanımla, sipariş detayında ata, listede filtrele). Canlı doğrulanmadı.
- Proformarechnung (nicht-steuerliches Dokument, Nummernkreis PF-). Anzahlungsrechnung (Avans faturası): echte Rechnung aus dem Rechnungskreis, Anteil oder Bruttobetrag, bei Mischsätzen je Steuersatz eine Zeile, Summe der Anzahlungen ≤ Bestellwert (unter Serienlock geprüft); Schlussrechnung zieht Anzahlungen (Netto+USt je Satz) als Negativzeilen ab, verweist auf die Anzahlungsrechnungen (PDF + CII-XML BG-3, TypeCode 386 für Anzahlung). Stornierte Anzahlungen werden nicht abgezogen; teilgutgeschriebene blockieren (manuell lösen). Buchung vereinfacht über Erlöskonten (kein „Erhaltene Anzahlungen“-Konto) – mit Steuerberatung abstimmen. XML nicht gegen KoSIT validiert; Autopilot/Agent stellen für Bestellungen mit Anzahlung keine Schlussrechnung automatisch aus.

## Çok para birimli belgeler (USD/GBP/CHF…)
- Fatura/iade/storno sipariş para biriminde kesilir; kur belge tarihinde sabitlenir (`Invoice.fxRate`, `rateDate`), KDV ve brüt tutarın EUR karşılığı saklanır (`taxCentsEur`, `grossCentsEur`).
- Kur kaynağı: ECB günlük referans (worker `fx` kuyruğu, yalnızca yabancı para siparişi olan tenant'lar için) veya elle kur (OWNER/ADMIN, denetim kaydı). 7 günden eski kur kullanılmaz → `fx_rate_missing`.
- Defter EUR tutulur (toplam = brüt EUR); storno EUR tutarları birebir tersler; kısmi iade orijinal kurla.
- PDF/XML: KDV EUR olarak gösterilir (BT-6 TaxCurrencyCode=EUR, ikinci TaxTotalAmount).
- Sınırlar: banka eşleştirme, nakit akışı ve marj raporu yalnızca EUR faturalar; yabancı para siparişlerinde avans faturası engelli (`advance_currency`); XML canlı doğrulanmadı.

## E-posta doğrulama + paylaşımlı rate limiter
- Kayıtta doğrulama e-postası (tek kullanımlık token, DB'de sha256, 48 saat, düğmeyle onay; yeniden gönderim 60 sn aralık + saatte 5). Doğrulanmamış hesap uygulamayı kullanır ama müşteriye e-posta, API anahtarı ve webhook oluşturma kapalıdır (`err.email_unverified`); panelde uyarı bandı. Davet/sıfırlama zaten doğrulanmış sayar.
- Rate limiter: `allowShared` Redis (`REDIS_URL`, atomik INCR+PEXPIRE) kullanır; Redis yoksa/erişilemezse instance başına bellek sayacına düşer (sınır korunur). Giriş, kayıt, sıfırlama, API, MCP ve agent uçları buna geçti.
- Sınırlar: canlı Redis/SMTP denenmedi; mevcut (önceden kayıtlı) kullanıcılar doğrulanmamış görünür ve bandı görür.

## Kargo: GLS + DPD
- GLS ShipIT REST (`/rs/shipments`, Basic auth, PDF etiket) ve DPD Shipper WS (SOAP: LoginService → ShipmentService storeOrders, ağırlık dekagram). Kimlik bilgileri şifreli; GLS endpoint'i yalnızca https + `gls-group.eu` (SSRF), DPD ana makineleri sabit.
- Sınırlar: AB dışı (gümrük) gönderiler reddedilir; alan adları/ürün kodları **sandbox'ta doğrulanmadı** (DPD/GLS müşteri sorumlusundan test hesabı gerekir); Hermes yok.

## Pazar yerleri: Kaufland, OTTO, Etsy
- Sipariş çekme (10 dk) + kargo bildirimi. Kaufland (HMAC imzalı Seller API v2, birim→sipariş gruplama), OTTO Market (OAuth password grant, v4 orders, v1 shipments), Etsy v3 (receipts, tracking; refresh token **rotasyonu** şifreli saklanır).
- Sınırlar: stok yazma yok (no-op); Etsy KDV oranı vermez → firma varsayılanı (19/7/0 %); Etsy OAuth token'ı dışarıda üretilmeli; hiçbiri canlı hesapla doğrulanmadı. Etsy'de eşzamanlı yenileme yarışı mümkün (tek worker concurrency=1 ile hafifletildi).

## Passkey (WebAuthn) ve OIDC SSO
- Passkey: kullanıcı doğrulamalı (UV) + keşfedilebilir kimlik, kullanıcı adsız giriş, hesap başına 10, tek kullanımlık 5 dk challenge, rpID/origin `APP_URL`'ye bağlı; passkey ile giriş MFA'yı karşılar (firma `requireMfa` ise de). Kriptografik doğrulama `@simplewebauthn/server` kütüphanesindedir; testlerde kütüphane taklit edildi, gerçek tarayıcı/cihazla denenmedi.
- SSO (OIDC, firma başına): kod akışı + PKCE S256 + state + nonce; ID token imza/iss/aud/exp/nonce/`email_verified` doğrulanır; IdP uçları SSRF korumalı. Hesap eşleme: (firma, issuer, sub) → o firmanın mevcut üyesi → (JIT açıksa) yeni MEMBER. Üyeliği olmayan mevcut hesap devralınmaz. **SSO oturumu yalnızca o firmaya bağlıdır** (başka firmaya geçemez).
- Sınırlar: alan adı DNS ile doğrulanmaz (ilk gelen alır); SCIM/SAML yok; IdP ile canlı denenmedi; DNS çözümü ile bağlantı ayrı (rebinding artık riski).
