/**
 * FinPulse API: Global Currency Exchange, IBAN and VAT Validator, SaaS PPP Pricing
 * Cloudflare Workers, zero dependencies, standard Web APIs only.
 */

const SERVICE = "finpulse-api";
const VERSION = "1.0.0";
const CACHE_TTL_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------
// FX rates (live, cached in memory for 15 minutes)
// ---------------------------------------------------------------------------

interface RateSet {
  base: string;
  date: string;
  source: string;
  rates: Record<string, number>;
  fetchedAt: number;
  stale?: boolean;
}

const rateCache = new Map<string, RateSet>();

const FRANKFURTER_SOURCE = "European Central Bank reference rates via Frankfurter API (api.frankfurter.dev)";
const ERAPI_SOURCE = "ExchangeRate-API open endpoint (open.er-api.com)";

async function fetchJson(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function cleanRates(input: Record<string, unknown>, base: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(input || {})) {
    const code = k.toUpperCase();
    if (/^[A-Z]{3}$/.test(code) && typeof v === "number" && isFinite(v) && v > 0) out[code] = v;
  }
  out[base] = 1;
  const sorted: Record<string, number> = {};
  for (const k of Object.keys(out).sort()) sorted[k] = out[k];
  return sorted;
}

async function fromFrankfurter(base: string): Promise<RateSet | null> {
  const data = await fetchJson("https://api.frankfurter.dev/v1/latest?base=" + encodeURIComponent(base));
  if (!data || !data.rates || typeof data.rates !== "object") return null;
  const rates = cleanRates(data.rates, base);
  if (Object.keys(rates).length < 2) return null;
  return { base, date: String(data.date || ""), source: FRANKFURTER_SOURCE, rates, fetchedAt: Date.now() };
}

async function fromErApi(base: string): Promise<RateSet | null> {
  const data = await fetchJson("https://open.er-api.com/v6/latest/" + encodeURIComponent(base));
  if (!data || data.result !== "success" || !data.rates) return null;
  const rates = cleanRates(data.rates, base);
  if (Object.keys(rates).length < 2) return null;
  let date = "";
  if (typeof data.time_last_update_unix === "number") {
    date = new Date(data.time_last_update_unix * 1000).toISOString().slice(0, 10);
  }
  return { base, date, source: ERAPI_SOURCE, rates, fetchedAt: Date.now() };
}

async function getRates(base: string): Promise<RateSet | null> {
  const cached = rateCache.get(base);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached;
  let fresh = await fromFrankfurter(base);
  if (!fresh) fresh = await fromErApi(base);
  if (fresh) {
    rateCache.set(base, fresh);
    return fresh;
  }
  if (cached) return { ...cached, stale: true };
  return null;
}

/** Rate to convert 1 unit of base-set currency into target; may use fallback provider. */
async function rateFor(set: RateSet, target: string): Promise<{ rate: number; source: string; date: string } | null> {
  if (set.rates[target] !== undefined) return { rate: set.rates[target], source: set.source, date: set.date };
  const alt = await fromErApi(set.base);
  if (alt && alt.rates[target] !== undefined) return { rate: alt.rates[target], source: alt.source, date: alt.date };
  return null;
}

// ---------------------------------------------------------------------------
// IBAN registry (ISO 13616): 89 countries, BBAN structure from SWIFT registry
// ---------------------------------------------------------------------------

interface IbanSpec { name: string; len: number; sepa: boolean; bban: RegExp; example: string }

const IBAN_REGISTRY: Record<string, IbanSpec> = {
  AL: { name: "Albania", len: 28, sepa: true, bban: /^(\d{8})([A-Z0-9]{16})$/, example: "AL35202111090000000001234567" },
  AD: { name: "Andorra", len: 24, sepa: true, bban: /^(\d{4})(\d{4})([A-Z0-9]{12})$/, example: "AD1400080001001234567890" },
  AT: { name: "Austria", len: 20, sepa: true, bban: /^(\d{5})(\d{11})$/, example: "AT483200000012345864" },
  AZ: { name: "Azerbaijan", len: 28, sepa: false, bban: /^([A-Z]{4})([A-Z0-9]{20})$/, example: "AZ77VTBA00000000001234567890" },
  BH: { name: "Bahrain", len: 22, sepa: false, bban: /^([A-Z]{4})([A-Z0-9]{14})$/, example: "BH02CITI00001077181611" },
  BE: { name: "Belgium", len: 16, sepa: true, bban: /^(\d{3})(\d{7})(\d{2})$/, example: "BE71096123456769" },
  BA: { name: "Bosnia and Herzegovina", len: 20, sepa: false, bban: /^(\d{3})(\d{3})(\d{8})(\d{2})$/, example: "BA393385804800211234" },
  BR: { name: "Brazil", len: 29, sepa: false, bban: /^([A-Z0-9]{8})(\d{5})(\d{10})([A-Z0-9]{1})([A-Z0-9]{1})$/, example: "BR1500000000000010932840814P2" },
  BG: { name: "Bulgaria", len: 22, sepa: true, bban: /^([A-Z]{4})(\d{4})(\d{2})([A-Z0-9]{8})$/, example: "BG19STSA93000123456789" },
  CR: { name: "Costa Rica", len: 22, sepa: false, bban: /^(\d{4})(\d{14})$/, example: "CR23015108410026012345" },
  HR: { name: "Croatia", len: 21, sepa: true, bban: /^(\d{7})(\d{10})$/, example: "HR1723600001101234565" },
  CY: { name: "Cyprus", len: 28, sepa: true, bban: /^(\d{3})(\d{5})([A-Z0-9]{16})$/, example: "CY21002001950000357001234567" },
  CZ: { name: "Czech Republic", len: 24, sepa: true, bban: /^(\d{4})(\d{16})$/, example: "CZ5508000000001234567899" },
  FO: { name: "Faroe Islands", len: 18, sepa: false, bban: /^(\d{4})(\d{9})(\d{1})$/, example: "FO0664600004330406" },
  GL: { name: "Greenland", len: 18, sepa: false, bban: /^(\d{4})(\d{9})(\d{1})$/, example: "GL9264710002171039" },
  DK: { name: "Denmark", len: 18, sepa: true, bban: /^(\d{4})(\d{9})(\d{1})$/, example: "DK9520000123456789" },
  DO: { name: "Dominican Republic", len: 28, sepa: false, bban: /^([A-Z0-9]{4})(\d{20})$/, example: "DO22ACAU00000000000123456789" },
  EE: { name: "Estonia", len: 20, sepa: true, bban: /^(\d{2})(\d{14})$/, example: "EE471000001020145685" },
  EG: { name: "Egypt", len: 29, sepa: false, bban: /^(\d{4})(\d{4})(\d{17})$/, example: "EG800002000156789012345180002" },
  FI: { name: "Finland", len: 18, sepa: true, bban: /^(\d{3})(\d{11})$/, example: "FI1410093000123458" },
  FR: { name: "France", len: 27, sepa: true, bban: /^(\d{5})(\d{5})([A-Z0-9]{11})(\d{2})$/, example: "FR7630006000011234567890189" },
  GE: { name: "Georgia", len: 22, sepa: false, bban: /^([A-Z]{2})(\d{16})$/, example: "GE60NB0000000123456789" },
  DE: { name: "Germany", len: 22, sepa: true, bban: /^(\d{8})(\d{10})$/, example: "DE75512108001245126199" },
  GI: { name: "Gibraltar", len: 23, sepa: true, bban: /^([A-Z]{4})([A-Z0-9]{15})$/, example: "GI56XAPO000001234567890" },
  GR: { name: "Greece", len: 27, sepa: true, bban: /^(\d{3})(\d{4})([A-Z0-9]{16})$/, example: "GR9608100010000001234567890" },
  GT: { name: "Guatemala", len: 28, sepa: false, bban: /^([A-Z0-9]{4})([A-Z0-9]{20})$/, example: "GT20AGRO00000000001234567890" },
  HU: { name: "Hungary", len: 28, sepa: true, bban: /^(\d{3})(\d{4})(\d{1})(\d{15})(\d{1})$/, example: "HU93116000060000000012345676" },
  IS: { name: "Iceland", len: 26, sepa: true, bban: /^(\d{4})(\d{2})(\d{6})(\d{10})$/, example: "IS750001121234563108962099" },
  IE: { name: "Ireland", len: 22, sepa: true, bban: /^([A-Z]{4})(\d{6})(\d{8})$/, example: "IE06BOFI90008412345671" },
  IL: { name: "Israel", len: 23, sepa: false, bban: /^(\d{3})(\d{3})(\d{13})$/, example: "IL170108000000012612345" },
  IT: { name: "Italy", len: 27, sepa: true, bban: /^([A-Z]{1})(\d{5})(\d{5})([A-Z0-9]{12})$/, example: "IT60X0542811101000000123456" },
  JO: { name: "Jordan", len: 30, sepa: false, bban: /^([A-Z]{4})(\d{4})([A-Z0-9]{18})$/, example: "JO71CBJO0000000000001234567890" },
  KZ: { name: "Kazakhstan", len: 20, sepa: false, bban: /^(\d{3})([A-Z0-9]{13})$/, example: "KZ244350000012344567" },
  XK: { name: "Kosovo", len: 20, sepa: false, bban: /^(\d{4})(\d{10})(\d{2})$/, example: "XK051212012345678906" },
  KW: { name: "Kuwait", len: 30, sepa: false, bban: /^([A-Z]{4})([A-Z0-9]{22})$/, example: "KW81CBKU0000000000001234560101" },
  LV: { name: "Latvia", len: 21, sepa: true, bban: /^([A-Z]{4})([A-Z0-9]{13})$/, example: "LV97HABA0012345678910" },
  LB: { name: "Lebanon", len: 28, sepa: false, bban: /^(\d{4})([A-Z0-9]{20})$/, example: "LB92000700000000123123456123" },
  LI: { name: "Liechtenstein", len: 21, sepa: true, bban: /^(\d{5})([A-Z0-9]{12})$/, example: "LI7408806123456789012" },
  LT: { name: "Lithuania", len: 20, sepa: true, bban: /^(\d{5})(\d{11})$/, example: "LT601010012345678901" },
  LU: { name: "Luxembourg", len: 20, sepa: true, bban: /^(\d{3})([A-Z0-9]{13})$/, example: "LU120010001234567891" },
  MK: { name: "North Macedonia", len: 19, sepa: true, bban: /^(\d{3})([A-Z0-9]{10})(\d{2})$/, example: "MK07200002785123453" },
  MT: { name: "Malta", len: 31, sepa: true, bban: /^([A-Z]{4})(\d{5})([A-Z0-9]{18})$/, example: "MT31MALT01100000000000000000123" },
  MR: { name: "Mauritania", len: 27, sepa: false, bban: /^(\d{5})(\d{5})(\d{11})(\d{2})$/, example: "MR1300020001010000123456753" },
  MU: { name: "Mauritius", len: 30, sepa: false, bban: /^([A-Z]{4})(\d{2})(\d{2})(\d{12})(\d{3})([A-Z]{3})$/, example: "MU43BOMM0101123456789101000MUR" },
  MD: { name: "Moldova", len: 24, sepa: true, bban: /^([A-Z0-9]{2})([A-Z0-9]{18})$/, example: "MD21EX000000000001234567" },
  MC: { name: "Monaco", len: 27, sepa: true, bban: /^(\d{5})(\d{5})([A-Z0-9]{11})(\d{2})$/, example: "MC5810096180790123456789085" },
  ME: { name: "Montenegro", len: 22, sepa: true, bban: /^(\d{3})(\d{13})(\d{2})$/, example: "ME25510000012345678920" },
  NL: { name: "Netherlands", len: 18, sepa: true, bban: /^([A-Z]{4})(\d{10})$/, example: "NL02ABNA0123456789" },
  NO: { name: "Norway", len: 15, sepa: true, bban: /^(\d{4})(\d{6})(\d{1})$/, example: "NO8330001234567" },
  PK: { name: "Pakistan", len: 24, sepa: false, bban: /^([A-Z]{4})([A-Z0-9]{16})$/, example: "PK36SCBL0000001123456702" },
  PS: { name: "Palestine", len: 29, sepa: false, bban: /^([A-Z]{4})([A-Z0-9]{21})$/, example: "PS92PALS000000000400123456702" },
  PL: { name: "Poland", len: 28, sepa: true, bban: /^(\d{8})(\d{16})$/, example: "PL10105000997603123456789123" },
  PT: { name: "Portugal", len: 25, sepa: true, bban: /^(\d{4})(\d{4})(\d{11})(\d{2})$/, example: "PT50003310311234567890197" },
  QA: { name: "Qatar", len: 29, sepa: false, bban: /^([A-Z]{4})([A-Z0-9]{21})$/, example: "QA54QNBA000000000000693123456" },
  RO: { name: "Romania", len: 24, sepa: true, bban: /^([A-Z]{4})([A-Z0-9]{16})$/, example: "RO66BACX0000001234567890" },
  SM: { name: "San Marino", len: 27, sepa: true, bban: /^([A-Z]{1})(\d{5})(\d{5})([A-Z0-9]{12})$/, example: "SM76P0854009812123456789123" },
  LC: { name: "Saint Lucia", len: 32, sepa: false, bban: /^([A-Z]{4})([A-Z0-9]{24})$/, example: "LC14BOSL123456789012345678901234" },
  ST: { name: "Sao Tome and Principe", len: 25, sepa: false, bban: /^(\d{4})(\d{4})(\d{11})(\d{2})$/, example: "ST23000200000289355710148" },
  SA: { name: "Saudi Arabia", len: 24, sepa: false, bban: /^(\d{2})([A-Z0-9]{18})$/, example: "SA4420000001234567891234" },
  RS: { name: "Serbia", len: 22, sepa: true, bban: /^(\d{3})(\d{13})(\d{2})$/, example: "RS35105008123123123173" },
  SK: { name: "Slovakia", len: 24, sepa: true, bban: /^(\d{4})(\d{6})(\d{10})$/, example: "SK8975000000000012345671" },
  SI: { name: "Slovenia", len: 19, sepa: true, bban: /^(\d{5})(\d{8})(\d{2})$/, example: "SI56192001234567892" },
  ES: { name: "Spain", len: 24, sepa: true, bban: /^(\d{4})(\d{4})(\d{1})(\d{1})(\d{10})$/, example: "ES7921000813610123456789" },
  SE: { name: "Sweden", len: 24, sepa: true, bban: /^(\d{3})(\d{16})(\d{1})$/, example: "SE7280000810340009783242" },
  CH: { name: "Switzerland", len: 21, sepa: true, bban: /^(\d{5})([A-Z0-9]{12})$/, example: "CH5604835012345678009" },
  TL: { name: "Timor-Leste", len: 23, sepa: false, bban: /^(\d{3})(\d{14})(\d{2})$/, example: "TL380010012345678910106" },
  TN: { name: "Tunisia", len: 24, sepa: false, bban: /^(\d{2})(\d{3})(\d{13})(\d{2})$/, example: "TN5904018104004942712345" },
  TR: { name: "Turkey", len: 26, sepa: false, bban: /^(\d{5})(\d{1})([A-Z0-9]{16})$/, example: "TR190006200009112345678901" },
  AE: { name: "United Arab Emirates", len: 23, sepa: false, bban: /^(\d{3})(\d{16})$/, example: "AE460090000000123456789" },
  GB: { name: "United Kingdom", len: 22, sepa: true, bban: /^([A-Z]{4})(\d{6})(\d{8})$/, example: "GB42BARC20036255555555" },
  VA: { name: "Vatican City", len: 22, sepa: true, bban: /^(\d{3})(\d{15})$/, example: "VA59001123000012345678" },
  VG: { name: "British Virgin Islands", len: 24, sepa: false, bban: /^([A-Z]{4})(\d{16})$/, example: "VG07ABVI0000000123456789" },
  UA: { name: "Ukraine", len: 29, sepa: false, bban: /^[0-9]{6}[A-Z0-9]{19}$/, example: "UA903052992990004149123456789" },
  SC: { name: "Seychelles", len: 31, sepa: false, bban: /^([A-Z]{4})(\d{2})(\d{2})(\d{16})([A-Z]{3})$/, example: "SC74MCBL01031234567890123456USD" },
  IQ: { name: "Iraq", len: 23, sepa: false, bban: /^([A-Z]{4})(\d{3})(\d{12})$/, example: "IQ20CBIQ861800101010500" },
  BY: { name: "Belarus", len: 28, sepa: false, bban: /^([A-Z0-9]{4})(\d{4})([A-Z0-9]{16})$/, example: "BY86AKBB10100000002966000000" },
  SV: { name: "El Salvador", len: 28, sepa: false, bban: /^([A-Z0-9]{4})(\d{20})$/, example: "SV43ACAT00000000000000123123" },
  LY: { name: "Libya", len: 25, sepa: false, bban: /^(\d{3})(\d{3})(\d{15})$/, example: "LY38021001000000123456789" },
  SD: { name: "Sudan", len: 18, sepa: false, bban: /^(\d{2})(\d{12})$/, example: "SD8811123456789012" },
  BI: { name: "Burundi", len: 27, sepa: false, bban: /^(\d{5})(\d{5})(\d{11})(\d{2})$/, example: "BI1320001100010000123456789" },
  DJ: { name: "Djibouti", len: 27, sepa: false, bban: /^(\d{5})(\d{5})(\d{11})(\d{2})$/, example: "DJ2110002010010409943020008" },
  RU: { name: "Russia", len: 33, sepa: false, bban: /^(\d{9})(\d{5})([A-Z0-9]{15})$/, example: "RU0204452560040702810412345678901" },
  SO: { name: "Somalia", len: 23, sepa: false, bban: /^(\d{4})(\d{3})(\d{12})$/, example: "SO061000001123123456789" },
  NI: { name: "Nicaragua", len: 28, sepa: false, bban: /^([A-Z]{4})(\d{20})$/, example: "NI79BAMC00000000000003123123" },
  MN: { name: "Mongolia", len: 20, sepa: false, bban: /^(\d{4})(\d{12})$/, example: "MN580050099123456789" },
  FK: { name: "Falkland Islands", len: 18, sepa: false, bban: /^([A-Z]{2})(\d{12})$/, example: "FK12SC987654321098" },
  OM: { name: "Oman", len: 23, sepa: false, bban: /^(\d{3})([A-Z0-9]{16})$/, example: "OM040280000012345678901" },
  YE: { name: "Yemen", len: 30, sepa: false, bban: /^([A-Z]{4})(\d{4})([A-Z0-9]{18})$/, example: "YE20ALMF0000000000001234560101" },
  HN: { name: "Honduras", len: 28, sepa: false, bban: /^([A-Z]{4})([A-Z0-9]{20})$/, example: "HN54PISA00000000000000123124" },
};

function mod97(iban: string): number {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let numeric = "";
  for (const ch of rearranged) {
    const c = ch.charCodeAt(0);
    numeric += c >= 65 && c <= 90 ? String(c - 55) : ch;
  }
  return Number(BigInt(numeric) % 97n);
}

function formatIban(iban: string): string {
  return iban.replace(/(.{4})/g, "$1 ").trim();
}

function validateIban(raw: string) {
  const errors: string[] = [];
  const iban = raw.replace(/[\s\-\u00a0]/g, "").toUpperCase();
  const country = iban.slice(0, 2);
  const spec = IBAN_REGISTRY[country];
  const result: Record<string, unknown> = {
    valid: false,
    input: raw,
    iban_electronic: iban,
    iban_formatted: formatIban(iban),
    country_code: /^[A-Z]{2}$/.test(country) ? country : null,
    country_name: spec ? spec.name : null,
    check_digits: iban.length >= 4 ? iban.slice(2, 4) : null,
    bban: iban.length > 4 ? iban.slice(4) : null,
    expected_length: spec ? spec.len : null,
    actual_length: iban.length,
    sepa_member: spec ? spec.sepa : null,
    checksum_valid: false,
    errors,
  };
  if (!/^[A-Z0-9]*$/.test(iban)) errors.push("IBAN contains invalid characters; only letters and digits are allowed.");
  if (!/^[A-Z]{2}$/.test(country)) errors.push("IBAN must start with a two-letter ISO country code.");
  else if (!spec) errors.push("Country code " + country + " is not an IBAN-issuing country in the ISO 13616 registry.");
  if (iban.length >= 4 && !/^\d{2}$/.test(iban.slice(2, 4))) errors.push("Check digits (positions 3 and 4) must be numeric.");
  if (spec) {
    if (iban.length !== spec.len) errors.push("Invalid length for " + spec.name + ": expected " + spec.len + " characters, got " + iban.length + ".");
    const bban = iban.slice(4);
    if (!spec.bban.test(bban)) errors.push("BBAN structure does not match the " + spec.name + " format.");
    if (/^[A-Z0-9]+$/.test(iban) && iban.length >= 5) {
      const ok = mod97(iban) === 1;
      result.checksum_valid = ok;
      if (!ok) errors.push("Mod-97 checksum failed (ISO 7064); the IBAN check digits are incorrect.");
    }
  }
  result.valid = errors.length === 0;
  return result;
}

// ---------------------------------------------------------------------------
// VAT formats: EU 27 plus GB, XI, CH, NO
// ---------------------------------------------------------------------------

interface VatSpec { name: string; eu: boolean; re: RegExp; desc: string }

const VAT_REGISTRY: Record<string, VatSpec> = {
  AT: { name: "Austria", eu: true, re: /^U\d{8}$/, desc: "AT followed by U and 8 digits" },
  BE: { name: "Belgium", eu: true, re: /^[01]\d{9}$/, desc: "BE followed by 10 digits starting with 0 or 1" },
  BG: { name: "Bulgaria", eu: true, re: /^\d{9,10}$/, desc: "BG followed by 9 or 10 digits" },
  CY: { name: "Cyprus", eu: true, re: /^\d{8}[A-Z]$/, desc: "CY followed by 8 digits and 1 letter" },
  CZ: { name: "Czech Republic", eu: true, re: /^\d{8,10}$/, desc: "CZ followed by 8, 9 or 10 digits" },
  DE: { name: "Germany", eu: true, re: /^\d{9}$/, desc: "DE followed by 9 digits" },
  DK: { name: "Denmark", eu: true, re: /^\d{8}$/, desc: "DK followed by 8 digits" },
  EE: { name: "Estonia", eu: true, re: /^\d{9}$/, desc: "EE followed by 9 digits" },
  EL: { name: "Greece", eu: true, re: /^\d{9}$/, desc: "EL followed by 9 digits" },
  ES: { name: "Spain", eu: true, re: /^[A-Z0-9]\d{7}[A-Z0-9]$/, desc: "ES followed by 1 letter or digit, 7 digits and 1 letter or digit" },
  FI: { name: "Finland", eu: true, re: /^\d{8}$/, desc: "FI followed by 8 digits" },
  FR: { name: "France", eu: true, re: /^[A-HJ-NP-Z0-9]{2}\d{9}$/, desc: "FR followed by 2 alphanumeric characters (letters I and O excluded) and 9 digits" },
  HR: { name: "Croatia", eu: true, re: /^\d{11}$/, desc: "HR followed by 11 digits" },
  HU: { name: "Hungary", eu: true, re: /^\d{8}$/, desc: "HU followed by 8 digits" },
  IE: { name: "Ireland", eu: true, re: /^(\d{7}[A-W][A-I]?|\d[A-Z+*]\d{5}[A-W])$/, desc: "IE followed by 7 digits and 1 or 2 letters, or 1 digit, 1 letter or symbol, 5 digits and 1 letter" },
  IT: { name: "Italy", eu: true, re: /^\d{11}$/, desc: "IT followed by 11 digits" },
  LT: { name: "Lithuania", eu: true, re: /^(\d{9}|\d{12})$/, desc: "LT followed by 9 or 12 digits" },
  LU: { name: "Luxembourg", eu: true, re: /^\d{8}$/, desc: "LU followed by 8 digits" },
  LV: { name: "Latvia", eu: true, re: /^\d{11}$/, desc: "LV followed by 11 digits" },
  MT: { name: "Malta", eu: true, re: /^\d{8}$/, desc: "MT followed by 8 digits" },
  NL: { name: "Netherlands", eu: true, re: /^\d{9}B\d{2}$/, desc: "NL followed by 9 digits, the letter B and 2 digits" },
  PL: { name: "Poland", eu: true, re: /^\d{10}$/, desc: "PL followed by 10 digits" },
  PT: { name: "Portugal", eu: true, re: /^\d{9}$/, desc: "PT followed by 9 digits" },
  RO: { name: "Romania", eu: true, re: /^\d{2,10}$/, desc: "RO followed by 2 to 10 digits" },
  SE: { name: "Sweden", eu: true, re: /^\d{10}01$/, desc: "SE followed by 12 digits ending in 01" },
  SI: { name: "Slovenia", eu: true, re: /^\d{8}$/, desc: "SI followed by 8 digits" },
  SK: { name: "Slovakia", eu: true, re: /^\d{10}$/, desc: "SK followed by 10 digits" },
  GB: { name: "United Kingdom", eu: false, re: /^(\d{9}|\d{12}|(GD|HA)\d{3})$/, desc: "GB followed by 9 or 12 digits, or GD or HA followed by 3 digits" },
  XI: { name: "Northern Ireland", eu: false, re: /^(\d{9}|\d{12}|(GD|HA)\d{3})$/, desc: "XI followed by 9 or 12 digits, or GD or HA followed by 3 digits" },
  CHE: { name: "Switzerland", eu: false, re: /^\d{9}(MWST|TVA|IVA)?$/, desc: "CHE followed by 9 digits and optional MWST, TVA or IVA suffix" },
  NO: { name: "Norway", eu: false, re: /^\d{9}(MVA)?$/, desc: "NO followed by 9 digits and optional MVA suffix" },
};

function validateVat(raw: string) {
  const errors: string[] = [];
  let v = raw.replace(/[\s.\-\/\u00a0]/g, "").toUpperCase();
  let prefix = "";
  if (v.startsWith("CHE")) prefix = "CHE";
  else prefix = v.slice(0, 2);
  if (prefix === "GR") { prefix = "EL"; v = "EL" + v.slice(2); }
  if (prefix === "CH") { prefix = "CHE"; }
  const spec = VAT_REGISTRY[prefix];
  let body = v.slice(prefix.length);
  if (prefix === "CH") body = v.slice(2);
  const result: Record<string, unknown> = {
    valid: false,
    input: raw,
    normalized: spec ? prefix + body : v,
    country_code: spec ? prefix : (/^[A-Z]{2}/.test(v) ? v.slice(0, 2) : null),
    country_name: spec ? spec.name : null,
    eu_member: spec ? spec.eu : null,
    format_description: spec ? spec.desc : null,
    validation_level: "format",
    errors,
  };
  if (!spec) {
    errors.push("Unknown or unsupported VAT country prefix. Supported: EU 27 member states, GB, XI, CHE and NO.");
  } else {
    if (!spec.re.test(body)) errors.push("VAT number does not match the " + spec.name + " format: " + spec.desc + ".");
  }
  result.valid = errors.length === 0;
  return result;
}

// ---------------------------------------------------------------------------
// PPP dataset: World Bank ICP, Price level index (GDP), PA.NUS.GDP.PLI, 2023, US = 100
// ---------------------------------------------------------------------------

interface PppSpec { name: string; currency: string; pli: number }

const PPP_DATASET_INFO = {
  source: "World Bank International Comparison Program (ICP), indicator PA.NUS.GDP.PLI Price level index (GDP), reference year 2023, United States = 100",
  reference_year: 2023,
  method: "ppp_factor = country price level index / base country price level index; localized_price_usd = base_price_usd * ppp_factor. Factors are a transparent country-level GDP price level proxy, not a SaaS-specific index.",
};

const PPP_MARKETS: Record<string, PppSpec> = {
  US: { name: "United States", currency: "USD", pli: 100 },
  GB: { name: "United Kingdom", currency: "GBP", pli: 82.12 },
  DE: { name: "Germany", currency: "EUR", pli: 75.8 },
  FR: { name: "France", currency: "EUR", pli: 73.37 },
  JP: { name: "Japan", currency: "JPY", pli: 66.79 },
  CN: { name: "China", currency: "CNY", pli: 51.39 },
  IN: { name: "India", currency: "INR", pli: 24.7 },
  BR: { name: "Brazil", currency: "BRL", pli: 48.97 },
  MX: { name: "Mexico", currency: "MXN", pli: 54.91 },
  CA: { name: "Canada", currency: "CAD", pli: 84.43 },
  AU: { name: "Australia", currency: "AUD", pli: 90.02 },
  SG: { name: "Singapore", currency: "SGD", pli: 59.69 },
  KR: { name: "South Korea", currency: "KRW", pli: 62.12 },
  PL: { name: "Poland", currency: "PLN", pli: 45.69 },
  TR: { name: "Turkey", currency: "TRY", pli: 30.96 },
  ID: { name: "Indonesia", currency: "IDR", pli: 31.61 },
  VN: { name: "Vietnam", currency: "VND", pli: 28.75 },
  PH: { name: "Philippines", currency: "PHP", pli: 34.6 },
  ZA: { name: "South Africa", currency: "ZAR", pli: 39.8 },
  NG: { name: "Nigeria", currency: "NGN", pli: 24.55 },
  AR: { name: "Argentina", currency: "ARS", pli: 47.53 },
  CO: { name: "Colombia", currency: "COP", pli: 32.95 },
  CL: { name: "Chile", currency: "CLP", pli: 51.49 },
  EG: { name: "Egypt", currency: "EGP", pli: 18.64 },
  PK: { name: "Pakistan", currency: "PKR", pli: 22.61 },
  UA: { name: "Ukraine", currency: "UAH", pli: 29.07 },
  RO: { name: "Romania", currency: "RON", pli: 39.68 },
  CZ: { name: "Czech Republic", currency: "CZK", pli: 56.65 },
  SE: { name: "Sweden", currency: "SEK", pli: 80.27 },
  NL: { name: "Netherlands", currency: "EUR", pli: 79.01 },
  ES: { name: "Spain", currency: "EUR", pli: 60.17 },
  IT: { name: "Italy", currency: "EUR", pli: 65.09 },
  CH: { name: "Switzerland", currency: "CHF", pli: 111.19 },
  NO: { name: "Norway", currency: "NOK", pli: 84.43 },
  IL: { name: "Israel", currency: "ILS", pli: 94.26 },
  AE: { name: "United Arab Emirates", currency: "AED", pli: 63.9 },
  SA: { name: "Saudi Arabia", currency: "SAR", pli: 50.48 },
  AT: { name: "Austria", currency: "EUR", pli: 76.19 },
  BE: { name: "Belgium", currency: "EUR", pli: 76.06 },
  DK: { name: "Denmark", currency: "DKK", pli: 87.88 },
  FI: { name: "Finland", currency: "EUR", pli: 83.29 },
  IE: { name: "Ireland", currency: "EUR", pli: 80.05 },
  PT: { name: "Portugal", currency: "EUR", pli: 55.49 },
  GR: { name: "Greece", currency: "EUR", pli: 54.78 },
  HU: { name: "Hungary", currency: "HUF", pli: 47.89 },
  NZ: { name: "New Zealand", currency: "NZD", pli: 89.72 },
  MY: { name: "Malaysia", currency: "MYR", pli: 31.21 },
  TH: { name: "Thailand", currency: "THB", pli: 30.56 },
  HK: { name: "Hong Kong SAR, China", currency: "HKD", pli: 70.65 },
  BD: { name: "Bangladesh", currency: "BDT", pli: 27.86 },
  LK: { name: "Sri Lanka", currency: "LKR", pli: 26.29 },
  KE: { name: "Kenya", currency: "KES", pli: 30.73 },
  MA: { name: "Morocco", currency: "MAD", pli: 38.61 },
  PE: { name: "Peru", currency: "PEN", pli: 46.47 },
  QA: { name: "Qatar", currency: "QAR", pli: 63.08 },
  KW: { name: "Kuwait", currency: "KWD", pli: 64.22 },
  BG: { name: "Bulgaria", currency: "BGN", pli: 40.83 },
  HR: { name: "Croatia", currency: "EUR", pli: 46.45 },
  SK: { name: "Slovakia", currency: "EUR", pli: 53.67 },
  SI: { name: "Slovenia", currency: "EUR", pli: 58.17 },
  LT: { name: "Lithuania", currency: "EUR", pli: 53.08 },
  LV: { name: "Latvia", currency: "EUR", pli: 53.08 },
  EE: { name: "Estonia", currency: "EUR", pli: 61.96 },
  RS: { name: "Serbia", currency: "RSD", pli: 41.25 },
  UY: { name: "Uruguay", currency: "UYU", pli: 67.67 },
  KZ: { name: "Kazakhstan", currency: "KZT", pli: 33.41 },
  GH: { name: "Ghana", currency: "GHS", pli: 31.52 },
  IS: { name: "Iceland", currency: "ISK", pli: 99.93 },
  LU: { name: "Luxembourg", currency: "EUR", pli: 87.31 },
  CY: { name: "Cyprus", currency: "EUR", pli: 61.17 },
  MT: { name: "Malta", currency: "EUR", pli: 61.0 },
  CR: { name: "Costa Rica", currency: "CRC", pli: 58.61 },
  DO: { name: "Dominican Republic", currency: "DOP", pli: 41.11 },
  EC: { name: "Ecuador", currency: "USD", pli: 42.23 },
  JO: { name: "Jordan", currency: "JOD", pli: 42.85 },
  NP: { name: "Nepal", currency: "NPR", pli: 25.6 },
  GE: { name: "Georgia", currency: "GEL", pli: 33.01 },
  TN: { name: "Tunisia", currency: "TND", pli: 28.13 },
};

const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "IDR", "CLP", "ISK", "HUF", "COP", "PYG", "UGX", "RWF", "XOF", "XAF"]);
const THREE_DECIMAL = new Set(["KWD", "BHD", "OMR", "JOD", "TND"]);

function currencyDecimals(cur: string): number {
  if (ZERO_DECIMAL.has(cur)) return 0;
  if (THREE_DECIMAL.has(cur)) return 3;
  return 2;
}

function roundTo(n: number, d: number): number {
  const f = Math.pow(10, d);
  return Math.round((n + Number.EPSILON) * f) / f;
}

/** Charm price: x.99 for decimal currencies; for large zero-decimal amounts the largest value ending in 900/990 style just below. */
function charmPrice(amount: number, cur: string): number {
  const d = currencyDecimals(cur);
  if (d === 0) {
    if (amount < 10) return Math.max(1, Math.round(amount));
    const mag = Math.pow(10, Math.max(1, Math.floor(Math.log10(amount)) - 1));
    let c = Math.floor(amount / mag) * mag - mag / 10;
    if (c <= 0) c = Math.round(amount);
    return Math.round(c);
  }
  const unit = Math.pow(10, -d);
  if (amount < 1) return roundTo(amount, d);
  let c = Math.floor(amount) - unit;
  if (c > amount) c -= 1;
  if (amount - Math.floor(amount) >= 1 - unit - 1e-9) c = Math.floor(amount) + 1 - unit;
  if (c < 1 - unit) c = roundTo(amount, d);
  return roundTo(c, d);
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, Accept",
  "Access-Control-Max-Age": "86400",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS, ...extra },
  });
}

function err(status: number, message: string, details?: unknown): Response {
  return json({ error: true, status, message, ...(details !== undefined ? { details } : {}) }, status);
}

function isCurrency(c: string): boolean {
  return /^[A-Z]{3}$/.test(c);
}

function roundRate(n: number): number {
  return Number(n.toPrecision(8));
}

// ---------------------------------------------------------------------------
// OpenAPI
// ---------------------------------------------------------------------------

function buildOpenApi(origin: string) {
  const q = (name: string, description: string, required: boolean, example: string | number, type = "string") => ({
    name, in: "query", required, description, schema: { type }, example,
  });
  const ok = (description: string) => ({ "200": { description }, "400": { description: "Invalid or missing request parameters, returned as a JSON error object." } });
  return {
    openapi: "3.0.3",
    info: {
      title: "FinPulse Global Currency Exchange, IBAN VAT Validator and SaaS PPP Pricing API",
      version: VERSION,
      description: "Live currency exchange rates and conversion, ISO 13616 IBAN validation for 89 countries, EU, UK, Swiss and Norwegian VAT number format validation, and purchasing power parity localized SaaS pricing for 78 markets.",
    },
    servers: [{ url: origin }],
    paths: {
      "/health": { get: { operationId: "health", summary: "Service health check returning status, service name and version", description: "Returns the health status of the FinPulse API together with the service identifier and the current API version.", responses: ok("Service is healthy and responding to requests.") } },
      "/v1/rates": { get: { operationId: "getRates", summary: "Get live exchange rates for 30 or more major world currencies", description: "Returns live foreign exchange rates published by the European Central Bank for the requested base currency, with the rate date and the data source clearly reported.", parameters: [q("base", "Three letter ISO 4217 base currency code, defaults to USD", false, "USD")], responses: ok("Live exchange rates for the requested base currency.") } },
      "/v1/convert": { get: { operationId: "convertCurrency", summary: "Convert an amount between two currencies using live exchange rates", description: "Converts a monetary amount from one currency to another using live exchange rates and returns the applied rate, the inverse rate, the rate date and the data source.", parameters: [q("from", "Three letter ISO 4217 source currency code", true, "USD"), q("to", "Three letter ISO 4217 target currency code", true, "EUR"), q("amount", "Amount to convert, defaults to 1", false, 99, "number")], responses: ok("Conversion result with rate and converted amount.") } },
      "/v1/iban": { get: { operationId: "validateIban", summary: "Validate an IBAN with country length, BBAN structure and Mod-97 checks", description: "Validates an International Bank Account Number according to ISO 13616 for 89 countries, checking the country code, expected length, BBAN structure and the Mod-97 checksum, and returns formatted output.", parameters: [q("iban", "IBAN to validate, spaces and hyphens are ignored", true, "DE89370400440532013000")], responses: ok("IBAN validation result with details and errors.") } },
      "/v1/vat": { get: { operationId: "validateVat", summary: "Validate EU, UK, Swiss and Norwegian VAT number formats by country", description: "Checks a VAT identification number against the official per-country format rules for all 27 EU member states, the United Kingdom, Switzerland and Norway, and returns the normalized number and errors.", parameters: [q("vat", "VAT number including its country prefix", true, "DE123456789")], responses: ok("VAT format validation result with details and errors.") } },
      "/v1/ppp": { get: { operationId: "pppPricing", summary: "Calculate purchasing power parity localized SaaS pricing for a country", description: "Calculates a purchasing power parity adjusted local price for a SaaS product using World Bank price level index data for 78 markets and converts the result into local currency with live exchange rates.", parameters: [q("price", "Base price in US dollars", true, 29, "number"), q("country", "Two letter ISO 3166-1 alpha-2 target country code", true, "BR"), q("base_country", "Two letter country code of the base market, defaults to US", false, "US"), q("currency", "Set to local to price in the local currency, this is the default behaviour", false, "local")], responses: ok("Localized PPP pricing recommendation.") } },
      "/v1/stats": { get: { operationId: "stats", summary: "Get supported country, currency and market counts for this API", description: "Returns the API version and the number of supported IBAN countries, VAT jurisdictions, PPP markets and cached exchange rate base currencies.", responses: ok("Service statistics.") } },
      "/openapi.json": { get: { operationId: "openapi", summary: "Download the OpenAPI 3.0.3 specification document for this API", description: "Returns the machine readable OpenAPI 3.0.3 specification describing all FinPulse API endpoints, parameters and responses.", responses: ok("OpenAPI specification document.") } },
    },
  };
}

function overview(origin: string) {
  return {
    service: SERVICE,
    name: "FinPulse Global Currency Exchange, IBAN VAT Validator and SaaS PPP Pricing API",
    version: VERSION,
    description: "Live exchange rates and conversion, ISO 13616 IBAN validation, VAT number format validation, and PPP localized SaaS pricing.",
    documentation: origin + "/openapi.json",
    endpoints: [
      { path: "/health", description: "Service health check" },
      { path: "/v1/rates?base=USD", description: "Live exchange rates for a base currency" },
      { path: "/v1/convert?from=USD&to=EUR&amount=99", description: "Convert an amount between currencies" },
      { path: "/v1/iban?iban=DE89370400440532013000", description: "Validate an IBAN (ISO 13616, Mod-97)" },
      { path: "/v1/vat?vat=DE123456789", description: "Validate a VAT number format" },
      { path: "/v1/ppp?price=29&country=BR", description: "PPP localized SaaS pricing" },
      { path: "/v1/stats", description: "Supported coverage statistics" },
      { path: "/openapi.json", description: "OpenAPI 3.0.3 specification" },
    ],
  };
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

async function route(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const p = url.searchParams;

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "GET" && request.method !== "HEAD") return err(405, "Method not allowed. Only GET and OPTIONS are supported.");

  if (path === "/") return json(overview(url.origin));
  if (path === "/openapi.json") return json(buildOpenApi(url.origin));
  if (path === "/health") return json({ status: "ok", service: SERVICE, version: VERSION });

  if (path === "/v1/stats") {
    return json({
      service: SERVICE,
      version: VERSION,
      iban_countries: Object.keys(IBAN_REGISTRY).length,
      iban_sepa_countries: Object.values(IBAN_REGISTRY).filter((s) => s.sepa).length,
      vat_jurisdictions: Object.keys(VAT_REGISTRY).length,
      vat_eu_member_states: Object.values(VAT_REGISTRY).filter((s) => s.eu).length,
      ppp_markets: Object.keys(PPP_MARKETS).length,
      cached_rate_bases: rateCache.size,
      rate_cache_ttl_seconds: CACHE_TTL_MS / 1000,
      rate_sources: [FRANKFURTER_SOURCE, ERAPI_SOURCE],
      ppp_dataset: PPP_DATASET_INFO.source,
    });
  }

  if (path === "/v1/rates") {
    const base = (p.get("base") || "USD").trim().toUpperCase();
    if (!isCurrency(base)) return err(400, "Invalid base currency. Use a three letter ISO 4217 code such as USD.");
    const set = await getRates(base);
    if (!set) return err(502, "Live exchange rate providers are currently unavailable. Please retry later.");
    if (set.rates[base] === undefined && Object.keys(set.rates).length === 0) return err(400, "Unknown base currency.");
    const symbols = (p.get("symbols") || "").trim().toUpperCase();
    let rates = set.rates;
    if (symbols) {
      const want = symbols.split(",").map((s) => s.trim()).filter(Boolean);
      const bad = want.filter((s) => set.rates[s] === undefined);
      if (bad.length) return err(400, "Unsupported currency symbols for this base: " + bad.join(", "));
      rates = {};
      for (const s of want) rates[s] = set.rates[s];
    }
    return json({
      base,
      date: set.date,
      source: set.source,
      currency_count: Object.keys(rates).length,
      rates,
      cached_for_seconds: Math.round((Date.now() - set.fetchedAt) / 1000),
      ...(set.stale ? { stale: true, warning: "Live providers unavailable; returning last cached rates." } : {}),
    });
  }

  if (path === "/v1/convert") {
    const from = (p.get("from") || "").trim().toUpperCase();
    const to = (p.get("to") || "").trim().toUpperCase();
    const amountRaw = p.get("amount");
    const amount = amountRaw === null || amountRaw.trim() === "" ? 1 : Number(amountRaw);
    if (!isCurrency(from) || !isCurrency(to)) return err(400, "Parameters from and to are required as three letter ISO 4217 currency codes.");
    if (!isFinite(amount)) return err(400, "Parameter amount must be a finite number.");
    const set = await getRates(from);
    if (!set) return err(502, "Live exchange rate providers are currently unavailable. Please retry later.");
    const r = await rateFor(set, to);
    if (!r) return err(400, "Unsupported or unknown currency: " + to + ".");
    const converted = amount * r.rate;
    return json({
      from,
      to,
      amount,
      rate: roundRate(r.rate),
      converted: roundTo(converted, currencyDecimals(to)),
      converted_exact: converted,
      inverse_rate: roundRate(1 / r.rate),
      date: r.date,
      source: r.source,
      ...(set.stale && r.source === set.source ? { stale: true } : {}),
    });
  }

  if (path === "/v1/iban") {
    const iban = p.get("iban");
    if (!iban || !iban.trim()) return err(400, "Query parameter iban is required.");
    if (iban.length > 100) return err(400, "Query parameter iban is too long.");
    return json(validateIban(iban));
  }

  if (path === "/v1/vat") {
    const vat = p.get("vat");
    if (!vat || !vat.trim()) return err(400, "Query parameter vat is required.");
    if (vat.length > 60) return err(400, "Query parameter vat is too long.");
    return json(validateVat(vat));
  }

  if (path === "/v1/ppp") {
    const priceRaw = p.get("price");
    const price = priceRaw === null ? NaN : Number(priceRaw);
    const country = (p.get("country") || "").trim().toUpperCase();
    const baseCountry = (p.get("base_country") || "US").trim().toUpperCase();
    const currencyParam = (p.get("currency") || "local").trim().toUpperCase();
    if (!isFinite(price) || price <= 0) return err(400, "Query parameter price is required and must be a positive number in USD.");
    if (!country) return err(400, "Query parameter country is required as a two letter ISO country code.");
    const m = PPP_MARKETS[country];
    const b = PPP_MARKETS[baseCountry];
    if (!m) return err(400, "Unsupported country: " + country + ". See /v1/stats for coverage.", { supported_countries: Object.keys(PPP_MARKETS).sort() });
    if (!b) return err(400, "Unsupported base_country: " + baseCountry + ".");
    if (currencyParam !== "LOCAL" && !isCurrency(currencyParam)) return err(400, "Parameter currency must be local or a three letter ISO 4217 code.");

    const factor = m.pli / b.pli;
    const localizedUsd = price * factor;
    const discount = Math.max(0, (1 - factor) * 100);

    const usdSet = await getRates("USD");
    if (!usdSet) return err(502, "Live exchange rate providers are currently unavailable. Please retry later.");
    const localRate = await rateFor(usdSet, m.currency);
    if (!localRate) return err(502, "Live exchange rate for " + m.currency + " is currently unavailable.");
    const localAmount = localizedUsd * localRate.rate;

    const out: Record<string, unknown> = {
      base_price_usd: price,
      base_country: baseCountry,
      country_code: country,
      country_name: m.name,
      price_level_index: m.pli,
      base_price_level_index: b.pli,
      ppp_factor: roundTo(factor, 4),
      recommended_discount_percent: roundTo(discount, 2),
      localized_price_usd: roundTo(localizedUsd, 2),
      local_currency: m.currency,
      usd_to_local_rate: roundRate(localRate.rate),
      localized_price_local: roundTo(localAmount, currencyDecimals(m.currency)),
      rounded_charm_price: charmPrice(localAmount, m.currency),
      rounded_charm_price_currency: m.currency,
      fx_date: localRate.date,
      fx_source: localRate.source,
      ppp_dataset: PPP_DATASET_INFO,
    };
    if (currencyParam !== "LOCAL" && currencyParam !== m.currency) {
      const cr = await rateFor(usdSet, currencyParam);
      if (!cr) return err(400, "Unsupported or unknown currency: " + currencyParam + ".");
      const amt = localizedUsd * cr.rate;
      out.requested_currency = currencyParam;
      out.localized_price_requested_currency = roundTo(amt, currencyDecimals(currencyParam));
      out.rounded_charm_price_requested_currency = charmPrice(amt, currencyParam);
    }
    return json(out);
  }

  return err(404, "Endpoint not found.", { available: ["/", "/health", "/openapi.json", "/v1/rates", "/v1/convert", "/v1/iban", "/v1/vat", "/v1/ppp", "/v1/stats"] });
}

export default {
  async fetch(request: Request): Promise<Response> {
    try {
      const res = await route(request);
      if (request.method === "HEAD") return new Response(null, { status: res.status, headers: res.headers });
      return res;
    } catch (e) {
      return err(500, "Internal error while processing the request.");
    }
  },
};

export { validateIban, validateVat, IBAN_REGISTRY, VAT_REGISTRY, PPP_MARKETS };
