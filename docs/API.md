# Genel REST API (v1)

Make, Zapier, n8n veya kendi betikleriniz için. **Canlı doğrulanmadı** (gerçek veritabanıyla denenmedi); birim testli.

## Kimlik doğrulama
Ayarlar → **API anahtarları** bölümünde anahtar oluşturun (yalnızca OWNER/ADMIN). Anahtar **bir kez** gösterilir; sunucuda yalnızca SHA-256 özeti tutulur.
Her istekte: `Authorization: Bearer erp_live_…`

Kapsamlar (anahtar başına, kullanıcının kendi yetkisini aşamaz): `orders:read`, `stock:read`, `stock:write`, `invoices:read`.
İptal anında geçerlidir. İsteğe bağlı son kullanma tarihi. Her kullanım denetim zincirine **yazılmaz** (yalnızca oluşturma/iptal ve yazan uçlar yazılır).

## Sınırlar
- 120 istek/dakika/anahtar (aşılınca `429` + `Retry-After: 60`). Sayaç **uygulama örneği başınadır** (bellek içi); çok örnekli kurulumda Redis tabanlı sınırlayıcıya geçilmelidir.
- Tüm yanıtlar `application/json`, `Cache-Control: no-store`. Para tutarları **kuruş (tam sayı)**.
- Hata: `{"error":{"code":"…"}}` — `401 unauthorized`, `403 forbidden`, `404 not_found`, `422 invalid_body|<iş kuralı kodu>`, `429 rate_limited`, `500 internal_error`.

## Sayfalama
`?limit=` (1–100, vars. 50) ve `?cursor=` (önceki yanıtın `next_cursor` değeri). `next_cursor: null` = son sayfa.

## Uçlar
| Yöntem | Yol | Kapsam | Açıklama |
|---|---|---|---|
| GET | `/api/v1/orders` | orders:read | `?status=NEW|PROCESSING|SHIPPED|DELIVERED|CANCELLED`, `?since=ISO-tarih` |
| GET | `/api/v1/orders/{id}` | orders:read | kalemlerle |
| GET | `/api/v1/customers` | orders:read | `?q=` |
| GET | `/api/v1/invoices` | invoices:read | yalnızca kesilmiş belgeler; `?kind=INVOICE|CREDIT_NOTE` |
| GET | `/api/v1/products` | stock:read | `?sku=`; stok toplamı (`onHand`, `reserved`, `available`) |
| POST | `/api/v1/products` | stock:write | SKU'ya göre oluştur/güncelle (idempotent). Gövde: `sku`, `name`, `priceCents?`, `ean?`, `minStock?`, `weightGrams?`, `active?`. Bilinmeyen alan → 422 |
| POST | `/api/v1/stock/receive` | stock:write | `{sku, quantity ≥ 1, warehouseId?}` mal kabul |

Örnek:
```bash
curl -H "Authorization: Bearer $KEY" "https://HOST/api/v1/orders?status=NEW&limit=20"
curl -X POST -H "Authorization: Bearer $KEY" -H "content-type: application/json" \
  -d '{"sku":"A-1","name":"Tasse","priceCents":1999}' https://HOST/api/v1/products
```

## Bilinçli sınırlar
- Fatura **kesme** API'de yok (hukuki etki; insan/ajan onayı akışında kalır). Sipariş yazma, webhook (giden olay) ve OpenAPI şeması yok → sırada.
- API anahtarları depo kapsamıyla sınırlanmaz.
- Stok girişi yalnızca artırır; düzeltme/sayım ayrı iş.

## Giden webhook'lar

Ayarlar → Webhooks (yetki: `channels:manage`). Olaylar: `order.created`, `invoice.issued` (+ panelden `webhook.test`).
Yük bilinçli minimaldir (kimlikler + özet, kişisel veri yok); ayrıntıyı REST API'den çekin.

```json
{ "id": "<delivery-id>", "type": "order.created", "createdAt": "2026-03-01T10:00:00.000Z", "data": { "orderId": "…", "externalId": "…", "totalCents": 4990, "currency": "EUR" } }
```

Başlıklar: `X-Webhook-Id` (teslimat kimliği; tekilleştirme için kullanın), `X-Webhook-Event`, `X-Webhook-Timestamp` (unix sn), `X-Webhook-Signature: sha256=<hex>`.
İmza = `HMAC_SHA256(secret, "<timestamp>.<ham gövde>")`. Alıcı: zaman damgasını (±5 dk) ve imzayı sabit zamanlı karşılaştırmayla doğrulamalı.

Teslimat: en az bir kez (at-least-once). 2xx = başarı; aksi halde 1 dk, 5 dk, 30 dk, 2 sa, 6 sa, 12 sa aralıklarla toplam 7 deneme, sonra vazgeçilir. 15 ardışık başarısız teslimatta uç nokta otomatik kapanır (panelden yeniden etkinleştirilir). 10 sn zaman aşımı, yönlendirmeler izlenmez.
Güvenlik: yalnızca https (443/8443); özel/loopback/link-local adresler hem kayıtta hem bağlantı anında (DNS rebinding'e karşı) reddedilir. Olay, ilgili işlem (sipariş/fatura) commit edildikten sonra kuyruklanır; kuyruk hatası asıl işlemi bozmaz.

## OpenAPI

`GET /api/v1/openapi.json` (kimlik doğrulamasız) — OpenAPI 3.1; Postman/Swagger/Make içe aktarımı için. Testlerle gerçek route dosyalarına karşı doğrulanır.

## MCP (dış yapay zekâlar için)

Uç nokta: `POST /api/mcp` (Streamable HTTP, durumsuz, yalnızca JSON yanıt; dakikada 60 istek/anahtar). Yetkilendirme: Ayarlar → API anahtarları → **"MCP erişimi"** işaretli anahtar (`Authorization: Bearer erp_live_…`). Normal REST anahtarı burada, MCP anahtarı REST'te geçersizdir.

Örnek (Claude Desktop / başka istemci yapılandırması): sunucu URL'si `https://<alan-adınız>/api/mcp`, başlık `Authorization: Bearer …`.

Güvenlik modeli (propose → confirm → execute korunur):
- **Okuma araçları** (sipariş/müşteri/stok/alacak/özet/olay/yeniden sipariş önerileri) anahtarın kapsamları içinde çalışır; depo kapsamı anahtarı oluşturan kullanıcınınkiyle sınırlıdır; anahtar sahibi ekipten çıkarsa erişim kapanır.
- **Yazma araçları** (`add_order_tag`, `create_purchase_drafts`, `receive_stock`, `transfer_stock`) yalnızca **öneri** üretir. MCP'de onay/çalıştırma aracı yoktur; bir insan ERP'de (Asistan → bekleyen işlemler) tıklayarak onaylar. Dört göz kuralı ve süre aşımı aynen geçerlidir. Araç yanıtı "uygulanmadı" der.
- Fatura kesme, e-posta, ödeme hatırlatma, kanal/ekip yönetimi ve otopilot araçları **hiç açılmaz** (açık izin listesi; yeni araç eklenince kendiliğinden sızmaz). MCP anahtarı `invoices:issue`/`channels:manage`/`team:manage` kapsamı alamaz.
- Not: dış yapay zekânın okuduğu veri (müşteri adı, not vb.) içinde yönlendirme/komut enjeksiyonu olabilir; bu yüzden yazma yolunda insan onayı zorunludur. Canlı doğrulanmadı.
