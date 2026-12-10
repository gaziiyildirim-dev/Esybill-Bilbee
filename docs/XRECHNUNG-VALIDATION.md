# E-Rechnung doğrulama (yayından önce ZORUNLU)

Üretilen CII XML'i bu ortamda yalnızca iyi-biçimlilik (xmllint) ve iç tutarlılık testleriyle kontrol ettik.
Resmî doğrulama için KoSIT Prüftool (Java) + XRechnung konfigürasyonu kullanın:

1. https://github.com/itplr-kosit/validator → son sürüm "standalone" jar
2. https://github.com/itplr-kosit/validator-configuration-xrechnung → son sürüm konfigürasyon (scenarios.xml)
3. `java -jar validator-<v>-standalone.jar -s scenarios.xml -r <rapor-dizini> fatura.xml`
4. CI'da örnek faturaları (STANDARD, REVERSE_CHARGE, EXPORT_ZERO, EXEMPT, Gutschrift) her değişiklikte doğrulayın.
5. ZUGFeRD için ayrıca PDF/A-3 + gömülü `factur-x.xml` doğrulaması (örn. Mustang veya veraPDF) yapın.
