// Comprehensive mapping of ISO 3166-1 alpha-2 country codes to 5sim country identifiers.
// 5sim uses lowercase names without spaces (e.g., 'usa', 'england', 'southafrica').
// This covers all 153 countries supported by 5sim.net.
//
// Note: Russia and China are NOT supported by 5sim — this is a provider limitation.

const COUNTRY_MAP = {
  // ── Major English-speaking ──
  US: 'usa', GB: 'england', CA: 'canada', AU: 'australia', NZ: 'newzealand',
  IE: 'ireland',

  // ── Europe ──
  DE: 'germany', FR: 'france', IT: 'italy', ES: 'spain', PT: 'portugal',
  NL: 'netherlands', BE: 'belgium', CH: 'switzerland', AT: 'austria',
  SE: 'sweden', NO: 'norway', DK: 'denmark', FI: 'finland',
  PL: 'poland', CZ: 'czech', SK: 'slovakia', HU: 'hungary', RO: 'romania',
  BG: 'bulgaria', HR: 'croatia', SI: 'slovenia', RS: 'serbia',
  BA: 'bosnia', ME: 'montenegro', MK: 'northmacedonia', AL: 'albania',
  GR: 'greece', CY: 'cyprus', MT: 'malta', IS: 'iceland',
  EE: 'estonia', LV: 'latvia', LT: 'lithuania', LU: 'luxembourg',
  MD: 'moldova', UA: 'ukraine', BY: 'belarus',
  AD: 'andorra', MC: 'monaco', SM: 'sanmarino', VA: 'vatican',
  LI: 'liechtenstein', FO: 'faroeislands', GI: 'gibraltar',
  IM: 'isleofman', JE: 'jersey', GG: 'guernsey',

  // ── Asia ──
  JP: 'japan', KR: 'southkorea', CN: 'china', // NOT SUPPORTED by 5sim
  HK: 'hongkong', TW: 'taiwan', MO: 'macau', SG: 'singapore',
  MY: 'malaysia', TH: 'thailand', VN: 'vietnam', ID: 'indonesia',
  PH: 'philippines', IN: 'india', PK: 'pakistan', BD: 'bangladesh',
  LK: 'srilanka', NP: 'nepal', BT: 'bhutane', MV: 'maldives',
  MM: 'myanmar', KH: 'cambodia', LA: 'laos', BN: 'brunei',
  MN: 'mongolia', KZ: 'kazakhstan', KG: 'kyrgyzstan', TJ: 'tajikistan',
  TM: 'turkmenistan', UZ: 'uzbekistan', AF: 'afghanistan',
  IR: 'iran', IQ: 'iraq', IL: 'israel', JO: 'jordan', LB: 'lebanon',
  SY: 'syria', YE: 'yemen', OM: 'oman', AE: 'uae', QA: 'qatar',
  BH: 'bahrain', KW: 'kuwait', SA: 'saudiarabia', TR: 'turkey',
  GE: 'georgia', AM: 'armenia', AZ: 'azerbaijan',

  // ── Africa ──
  ZA: 'southafrica', NG: 'nigeria', KE: 'kenya', GH: 'ghana',
  ET: 'ethiopia', TZ: 'tanzania', UG: 'uganda', RW: 'rwanda',
  MA: 'morocco', DZ: 'algeria', TN: 'tunisia', LY: 'libya',
  EG: 'egypt', SD: 'sudan', SS: 'southsudan', ER: 'eritrea',
  DJ: 'djibouti', SO: 'somalia', KE: 'kenya', MW: 'malawi',
  MZ: 'mozambique', ZM: 'zambia', ZW: 'zimbabwe', BW: 'botswana',
  NA: 'namibia', SZ: 'swaziland', LS: 'lesotho', MG: 'madagascar',
  MU: 'mauritius', SC: 'seychelles', KM: 'comoros',
  SN: 'senegal', ML: 'mali', BF: 'burkinafaso', NE: 'niger',
  TD: 'chad', CF: 'centralafrican', CM: 'cameroon', GA: 'gabon',
  CG: 'congo', CD: 'democraticrepublic', GQ: 'equatorialguinea',
  ST: 'saotome', CV: 'capeverde', GW: 'guinea', GN: 'guinea',
  SL: 'sierraleone', LR: 'liberia', CI: 'ivorycoast', TG: 'togo',
  BJ: 'benin', NG: 'nigeria', GH: 'ghana',

  // ── North America ──
  MX: 'mexico', GT: 'guatemala', BZ: 'belize', SV: 'salvador',
  HN: 'honduras', NI: 'nicaragua', CR: 'costarica', PA: 'panama',
  CU: 'cuba', DO: 'dominicana', HT: 'haiti', JM: 'jamaica',
  BS: 'bahamas', BB: 'barbados', TT: 'trinidad', GY: 'guyana',
  SR: 'suriname', GF: 'frenchguiana',

  // ── South America ──
  BR: 'brazil', AR: 'argentina', CL: 'chile', CO: 'colombia',
  PE: 'peru', VE: 'venezuela', EC: 'ecuador', BO: 'bolivia',
  PY: 'paraguay', UY: 'uruguay',

  // ── Oceania ──
  FJ: 'fiji', PG: 'papuanewguinea', WS: 'samoa', TO: 'tonga',
  VU: 'vanuatu', SB: 'solomonislands', NC: 'newcaledonia',
  PF: 'frenchpolynesia', GU: 'guam', AS: 'americansamoa',
  MP: 'northernmarian', PR: 'puertorico', VI: 'virginislands',
  CK: 'cookislands', NU: 'niue', TK: 'tokelau',

  // ── Caribbean ──
  AG: 'antiguaandbarbuda', DM: 'dominica', GD: 'grenada',
  KN: 'saintkittsandnevis', LC: 'saintlucia',
  VC: 'saintvincentandgrenadines', AW: 'aruba',
  BM: 'bermuda', KY: 'cayman', VG: 'britishvirgin',
  TC: 'turksandcaicos', MS: 'montserrat',

  // ── Other territories ──
  AQ: 'antarctica', BV: 'bouvet', HM: 'heard', TF: 'frenchsouthern',
  GS: 'southgeorgia', IO: 'britishindianocean', PN: 'pitcairn',
  SH: 'sainthelen', PM: 'saintpierre', WF: 'wallis',
};

// Reverse lookup: 5sim country name -> ISO code
const REVERSE_MAP = {};
for (const [iso, fiveSim] of Object.entries(COUNTRY_MAP)) {
  REVERSE_MAP[fiveSim] = iso;
}

// Country display names for UI
const COUNTRY_NAMES = {
  US: 'United States', GB: 'United Kingdom', CA: 'Canada', AU: 'Australia',
  NZ: 'New Zealand', IE: 'Ireland', DE: 'Germany', FR: 'France',
  IT: 'Italy', ES: 'Spain', PT: 'Portugal', NL: 'Netherlands',
  BE: 'Belgium', CH: 'Switzerland', AT: 'Austria', SE: 'Sweden',
  NO: 'Norway', DK: 'Denmark', FI: 'Finland', PL: 'Poland',
  CZ: 'Czech Republic', SK: 'Slovakia', HU: 'Hungary', RO: 'Romania',
  BG: 'Bulgaria', HR: 'Croatia', SI: 'Slovenia', RS: 'Serbia',
  ME: 'Montenegro', MK: 'North Macedonia', AL: 'Albania',
  GR: 'Greece', CY: 'Cyprus', MT: 'Malta', IS: 'Iceland',
  EE: 'Estonia', LV: 'Latvia', LT: 'Lithuania', LU: 'Luxembourg',
  MD: 'Moldova', UA: 'Ukraine', BY: 'Belarus',
  JP: 'Japan', KR: 'South Korea', HK: 'Hong Kong', TW: 'Taiwan',
  MO: 'Macau', SG: 'Singapore', MY: 'Malaysia', TH: 'Thailand',
  VN: 'Vietnam', ID: 'Indonesia', PH: 'Philippines', IN: 'India',
  PK: 'Pakistan', BD: 'Bangladesh', LK: 'Sri Lanka', NP: 'Nepal',
  BT: 'Bhutan', MV: 'Maldives', MM: 'Myanmar', KH: 'Cambodia',
  LA: 'Laos', BN: 'Brunei', MN: 'M Mongolia', KZ: 'Kazakhstan',
  KG: 'Kyrgyzstan', TJ: 'Tajikistan', TM: 'Turkmenistan',
  UZ: 'Uzbekistan', AF: 'Afghanistan', IL: 'Israel', JO: 'Jordan',
  LB: 'Lebanon', SY: 'Syria', YE: 'Yemen', OM: 'Oman',
  AE: 'UAE', QA: 'Qatar', BH: 'Bahrain', KW: 'Kuwait',
  SA: 'Saudi Arabia', TR: 'Turkey', GE: 'Georgia', AM: 'Armenia',
  AZ: 'Azerbaijan', ZA: 'South Africa', NG: 'Nigeria',
  KE: 'Kenya', GH: 'Ghana', ET: 'Ethiopia', TZ: 'Tanzania',
  UG: 'Uganda', RW: 'Rwanda', MA: 'Morocco', DZ: 'Algeria',
  TN: 'Tunisia', LY: 'Libya', EG: 'Egypt', SD: 'Sudan',
  SS: 'South Sudan', ER: 'Eritrea', DJ: 'Djibouti', SO: 'Somalia',
  MW: 'Malawi', MZ: 'Mozambique', ZM: 'Zambia', ZW: 'Zimbabwe',
  BW: 'Botswana', NA: 'Namibia', SZ: 'Eswatini', LS: 'Lesotho',
  MG: 'Madagascar', MU: 'Mauritius', SC: 'Seychelles',
  KM: 'Comoros', SN: 'Senegal', ML: 'Mali', BF: 'Burkina Faso',
  NE: 'Niger', TD: 'Chad', CF: 'Central African Republic',
  CM: 'Cameroon', GA: 'Gabon', CG: 'Congo', GQ: 'Equatorial Guinea',
  CV: 'Cape Verde', GW: 'Guinea-Bissau', GN: 'Guinea',
  SL: 'Sierra Leone', LR: 'Liberia', CI: 'Ivory Coast',
  TG: 'Togo', BJ: 'Benin', MX: 'Mexico', GT: 'Guatemala',
  BZ: 'Belize', SV: 'El Salvador', HN: 'Honduras',
  NI: 'Nicaragua', CR: 'Costa Rica', PA: 'Panama',
  CU: 'Cuba', DO: 'Dominican Republic', HT: 'Haiti',
  JM: 'Jamaica', BS: 'Bahamas', BB: 'Barbados', TT: 'Trinidad and Tobago',
  GY: 'Guyana', SR: 'Suriname', GF: 'French Guiana',
  BR: 'Brazil', AR: 'Argentina', CL: 'Chile', CO: 'Colombia',
  PE: 'Peru', VE: 'Venezuela', EC: 'Ecuador', BO: 'Bolivia',
  PY: 'Paraguay', UY: 'Uruguay',
  FJ: 'Fiji', PG: 'Papua New Guinea', WS: 'Samoa', TO: 'Tonga',
  VU: 'Vanuatu', SB: 'Solomon Islands', NC: 'New Caledonia',
  PF: 'French Polynesia', GU: 'Guam', AS: 'American Samoa',
  PR: 'Puerto Rico', AG: 'Antigua and Barbuda', DM: 'Dominica',
  GD: 'Grenada', KN: 'Saint Kitts and Nevis', LC: 'Saint Lucia',
  VC: 'Saint Vincent and the Grenadines', AW: 'Aruba',
  BM: 'Bermuda', KY: 'Cayman Islands', VG: 'British Virgin Islands',
  TC: 'Turks and Caicos', MS: 'Montserrat',
};

function isoTo5sim(isoCode) {
  return COUNTRY_MAP[(isoCode || '').toUpperCase()] || null;
}

function fiveSimToIso(fiveSimName) {
  return REVERSE_MAP[fiveSimName] || null;
}

function getCountryName(isoCode) {
  return COUNTRY_NAMES[(isoCode || '').toUpperCase()] || isoCode;
}

// List of all supported ISO codes
function getSupportedIsoCodes() {
  return Object.keys(COUNTRY_MAP);
}

module.exports = {
  COUNTRY_MAP,
  REVERSE_MAP,
  COUNTRY_NAMES,
  isoTo5sim,
  fiveSimToIso,
  getCountryName,
  getSupportedIsoCodes,
};
