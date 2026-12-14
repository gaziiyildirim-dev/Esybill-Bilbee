/** OpenAPI 3.1 açıklaması (elle yazılmış; testte gerçek route dosyalarıyla uyumu denetlenir). */
const page = [
  { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
  { name: "cursor", in: "query", schema: { type: "string" }, description: "Önceki yanıtın next_cursor değeri" },
];
const list = (summary: string, scope: string, item: string, params: unknown[] = []) => ({
  get: { summary, description: `Gerekli kapsam: ${scope}`, security: [{ bearer: [scope] }], parameters: [...page, ...params], responses: { 200: { description: "OK", content: { "application/json": { schema: { type: "object", properties: { data: { type: "array", items: { $ref: `#/components/schemas/${item}` } }, next_cursor: { type: ["string", "null"] } } } } } }, ...errs } },
});
const errs = { 401: { $ref: "#/components/responses/Error" }, 403: { $ref: "#/components/responses/Error" }, 429: { $ref: "#/components/responses/Error" } };

export const openapi = {
  openapi: "3.1.0",
  info: { title: "SaaS ERP API", version: "1.0.0", description: "Tutarlar cent (tamsayı). Hız sınırı: anahtar başına dakikada 120 istek. Fatura kesme API'de bilinçli olarak yoktur." },
  servers: [{ url: "/api/v1" }],
  security: [{ bearer: [] }],
  paths: {
    "/orders": list("Siparişleri listele", "orders:read", "Order", [{ name: "status", in: "query", schema: { type: "string", enum: ["NEW", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED"] } }, { name: "since", in: "query", schema: { type: "string", format: "date-time" } }]),
    "/orders/{id}": { get: { summary: "Tek sipariş (kalemlerle)", security: [{ bearer: ["orders:read"] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { 200: { description: "OK", content: { "application/json": { schema: { type: "object", properties: { data: { $ref: "#/components/schemas/Order" } } } } } }, 404: { $ref: "#/components/responses/Error" }, ...errs } } },
    "/customers": list("Müşterileri listele", "orders:read", "Customer", [{ name: "q", in: "query", schema: { type: "string", maxLength: 80 } }]),
    "/invoices": list("Faturaları listele", "invoices:read", "Invoice", [{ name: "kind", in: "query", schema: { type: "string", enum: ["INVOICE", "CREDIT_NOTE"] } }]),
    "/products": {
      ...list("Ürünleri stokla listele", "stock:read", "Product", [{ name: "sku", in: "query", schema: { type: "string" } }]),
      post: { summary: "Ürün oluştur/güncelle (SKU'ya göre)", security: [{ bearer: ["stock:write"] }], requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ProductInput" } } } }, responses: { 200: { description: "Güncellendi" }, 201: { description: "Oluşturuldu" }, 422: { $ref: "#/components/responses/Error" }, ...errs } },
    },
    "/stock/receive": { post: { summary: "Stok girişi", security: [{ bearer: ["stock:write"] }], requestBody: { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false, required: ["sku", "quantity"], properties: { sku: { type: "string" }, quantity: { type: "integer", minimum: 1 }, warehouseId: { type: "string" } } } } } }, responses: { 201: { description: "OK" }, 422: { $ref: "#/components/responses/Error" }, ...errs } } },
  },
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "Ayarlar → API anahtarları. Biçim: erp_live_…" } },
    responses: { Error: { description: "Hata", content: { "application/json": { schema: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" } } } } } } } } },
    schemas: {
      Order: { type: "object", properties: { id: { type: "string" }, number: { type: "string" }, externalId: { type: ["string", "null"] }, status: { type: "string" }, paymentStatus: { type: "string" }, currency: { type: "string" }, shippingCents: { type: "integer" }, totalCents: { type: "integer" }, tags: { type: "array", items: { type: "string" } }, placedAt: { type: "string", format: "date-time" }, customerId: { type: ["string", "null"] }, items: { type: "array", items: { type: "object", properties: { sku: { type: "string" }, name: { type: "string" }, quantity: { type: "integer" }, unitPriceCents: { type: "integer" }, taxRateBp: { type: "integer" } } } } } },
      Customer: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, company: { type: ["string", "null"] }, email: { type: ["string", "null"] }, vatId: { type: ["string", "null"] }, billingAddress: {} } },
      Invoice: { type: "object", properties: { id: { type: "string" }, number: { type: ["string", "null"] }, kind: { type: "string" }, status: { type: "string" }, issueDate: { type: ["string", "null"] }, dueDate: { type: ["string", "null"] }, currency: { type: "string" }, netCents: { type: "integer" }, taxCents: { type: "integer" }, grossCents: { type: "integer" }, paidCents: { type: "integer" }, orderId: { type: ["string", "null"] }, customerId: { type: ["string", "null"] }, fxRate: { type: "number", description: "Yalnızca yabancı para: 1 EUR = fxRate <currency>" }, taxCentsEur: { type: "integer" }, grossCentsEur: { type: "integer" } } },
      Product: { type: "object", properties: { id: { type: "string" }, sku: { type: "string" }, name: { type: "string" }, ean: { type: ["string", "null"] }, priceCents: { type: "integer" }, minStock: { type: "integer" }, active: { type: "boolean" }, weightGrams: { type: ["integer", "null"] }, stock: { type: "object", properties: { onHand: { type: "integer" }, reserved: { type: "integer" }, available: { type: "integer" } } } } },
      ProductInput: { type: "object", required: ["sku", "name"], properties: { sku: { type: "string" }, name: { type: "string" }, priceCents: { type: "integer", minimum: 0 }, ean: { type: ["string", "null"] }, minStock: { type: "integer", minimum: 0 }, weightGrams: { type: ["integer", "null"] }, active: { type: "boolean" } } },
    },
  },
} as const;
