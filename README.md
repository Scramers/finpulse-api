# FinPulse API

FinPulse is a zero-dependency Cloudflare Workers API for live currency exchange rates and conversion, ISO 13616 IBAN validation, VAT number format validation, and purchasing power parity (PPP) localized SaaS pricing.

## Endpoints

| Endpoint | Description |
| --- | --- |
| `GET /health` | Health check: status, service and version |
| `GET /v1/rates?base=USD` | Live exchange rates for a base currency (30 currencies from ECB reference rates) |
| `GET /v1/convert?from=USD&to=EUR&amount=99` | Convert an amount between two currencies using live rates |
| `GET /v1/iban?iban=DE89370400440532013000` | IBAN validation for 89 countries: country, length, BBAN structure, BigInt Mod-97 |
| `GET /v1/vat?vat=DE123456789` | VAT format validation for the EU 27, GB, XI, Switzerland (CHE) and Norway (NO) |
| `GET /v1/ppp?price=29&country=BR` | PPP localized SaaS price, converted to local currency with live FX, plus charm price |
| `GET /v1/stats` | Coverage counts and version |
| `GET /` and `GET /openapi.json` | Service overview and OpenAPI 3.0.3 specification |

Optional parameters: `/v1/rates` accepts `symbols=EUR,GBP`; `/v1/ppp` accepts `base_country=US` and `currency=local` or a three letter currency code.

All responses are JSON with `Access-Control-Allow-Origin: *`. `OPTIONS` returns 204.

## Exchange rate data

- Primary: European Central Bank reference rates via the Frankfurter API (`https://api.frankfurter.dev/v1/latest`).
- Fallback: `https://open.er-api.com/v6/latest/{base}`, used when Frankfurter is unavailable or does not cover the base or target currency (for example NGN, VND, AED).
- Rates are cached in isolate memory for 15 minutes. Every response reports `source` and `date`. Rates are never fabricated; if both providers fail and no cached data exists, the API returns 502.
- ECB rates are daily reference rates, not tick-by-tick market quotes.

## IBAN validation

The registry covers 89 IBAN-issuing countries with the expected length, BBAN structure pattern and SEPA membership. Input spaces and hyphens are stripped and letters uppercased. The checksum uses exact BigInt arithmetic and requires the rearranged numeric IBAN modulo 97 to equal 1.

## VAT validation

Validation is format based (official per-country structure and length). It does not query VIES or national registries, so a correctly formatted number is not proof of registration.

## PPP pricing

Factors come from the World Bank ICP indicator PA.NUS.GDP.PLI (Price level index, GDP, reference year 2023, United States = 100), covering 78 markets. `ppp_factor = country index / base country index`, `localized_price_usd = base_price_usd * ppp_factor`. This is a country-level GDP price level proxy, not a SaaS-specific index. Charm prices end in .99 for decimal currencies; zero-decimal currencies (JPY, KRW, VND and others) are rounded down to a clean value ending in 90 or 900 style.

## Development

```bash
node test/test.ts                                   # test suite (calls live rate providers)
node test/gen-openapi.ts                            # regenerate openapi.json
npx wrangler deploy --dry-run --outdir=/tmp/finpulse-bundle
npx wrangler deploy                                 # deploy
```
