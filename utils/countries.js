// Country mapping for 5sim.net — exactly matches their supported country list.
// 5sim supports 153 entries (152 unique ISO codes — France has 2: france + frenchguiana).
// Russia and China are NOT supported by 5sim — provider limitation.
//
// Source: https://5sim.net/v1/guest/countries (verified 2026-12-26)

const COUNTRY_MAP = {
  AF: 'afghanistan', AG: 'antiguaandbarbuda', AL: 'albania',
  AM: 'armenia', AO: 'angola', AR: 'argentina', AT: 'austria',
  AU: 'australia', AW: 'aruba', AZ: 'azerbaijan',
  BA: 'bih', BB: 'barbados', BD: 'bangladesh', BE: 'belgium',
  BF: 'burkinafaso', BG: 'bulgaria', BH: 'bahrain', BI: 'burundi',
  BJ: 'benin', BO: 'bolivia', BR: 'brazil', BS: 'bahamas',
  BT: 'bhutane', BW: 'botswana', BZ: 'belize',
  CA: 'canada', CG: 'congo', CI: 'ivorycoast', CL: 'chile',
  CM: 'cameroon', CO: 'colombia', CR: 'costarica', CV: 'capeverde',
  CY: 'cyprus', CZ: 'czech', DE: 'germany', DJ: 'djibouti',
  DK: 'denmark', DO: 'dominicana', DZ: 'algeria',
  EC: 'ecuador', EE: 'estonia', EG: 'egypt', ES: 'spain',
  ET: 'ethiopia', FI: 'finland', FR: 'france', GA: 'gabon',
  GB: 'england', GE: 'georgia', GH: 'ghana', GM: 'gambia',
  GN: 'guinea', GP: 'guadeloupe', GQ: 'equatorialguinea',
  GR: 'greece', GT: 'guatemala', GW: 'guineabissau', GY: 'guyana',
  HK: 'hongkong', HN: 'honduras', HR: 'croatia', HT: 'haiti',
  HU: 'hungary', ID: 'indonesia', IE: 'ireland', IL: 'israel',
  IN: 'india', IT: 'italy', JM: 'jamaica', JO: 'jordan',
  KE: 'kenya', KG: 'kyrgyzstan', KH: 'cambodia', KM: 'comoros',
  KN: 'saintkittsandnevis', KW: 'kuwait', KZ: 'kazakhstan',
  LA: 'laos', LC: 'saintlucia', LK: 'srilanka', LR: 'liberia',
  LS: 'lesotho', LT: 'lithuania', LU: 'luxembourg', LV: 'latvia',
  MA: 'morocco', MD: 'moldova', ME: 'montenegro', MG: 'madagascar',
  MK: 'northmacedonia', MN: 'mongolia', MO: 'macau', MR: 'mauritania',
  MU: 'mauritius', MV: 'maldives', MW: 'malawi', MX: 'mexico',
  MY: 'malaysia', MZ: 'mozambique', NA: 'namibia', NC: 'newcaledonia',
  NG: 'nigeria', NI: 'nicaragua', NL: 'netherlands', NO: 'norway',
  NP: 'nepal', OM: 'oman', PA: 'panama', PE: 'peru',
  PG: 'papuanewguinea', PH: 'philippines', PK: 'pakistan',
  PL: 'poland', PR: 'puertorico', PT: 'portugal', PY: 'paraguay',
  RE: 'reunion', RO: 'romania', RS: 'serbia', RW: 'rwanda',
  SA: 'saudiarabia', SB: 'solomonislands', SC: 'seychelles',
  SE: 'sweden', SI: 'slovenia', SK: 'slovakia', SL: 'sierraleone',
  SN: 'senegal', SR: 'suriname', SV: 'salvador', SZ: 'swaziland',
  TD: 'chad', TG: 'togo', TH: 'thailand', TJ: 'tajikistan',
  TL: 'easttimor', TM: 'turkmenistan', TN: 'tunisia', TT: 'tit',
  TW: 'taiwan', TZ: 'tanzania', UG: 'uganda', US: 'usa',
  UY: 'uruguay', UZ: 'uzbekistan', VC: 'saintvincentandgrenadines',
  VE: 'venezuela', VN: 'vietnam', WS: 'samoa', ZA: 'southafrica',
  ZM: 'zambia',
};

const COUNTRY_NAMES = {
  AF: 'Afghanistan', AG: 'Antigua and Barbuda', AL: 'Albania',
  AM: 'Armenia', AO: 'Angola', AR: 'Argentina', AT: 'Austria',
  AU: 'Australia', AW: 'Aruba', AZ: 'Azerbaijan',
  BA: 'Bosnia and Herzegovina', BB: 'Barbados', BD: 'Bangladesh',
  BE: 'Belgium', BF: 'Burkina Faso', BG: 'Bulgaria', BH: 'Bahrain',
  BI: 'Burundi', BJ: 'Benin', BO: 'Bolivia', BR: 'Brazil',
  BS: 'Bahamas', BT: 'Bhutan', BW: 'Botswana', BZ: 'Belize',
  CA: 'Canada', CG: 'Congo', CI: 'Ivory Coast', CL: 'Chile',
  CM: 'Cameroon', CO: 'Colombia', CR: 'Costa Rica', CV: 'Cape Verde',
  CY: 'Cyprus', CZ: 'Czechia', DE: 'Germany', DJ: 'Djibouti',
  DK: 'Denmark', DO: 'Dominican Republic', DZ: 'Algeria',
  EC: 'Ecuador', EE: 'Estonia', EG: 'Egypt', ES: 'Spain',
  ET: 'Ethiopia', FI: 'Finland', FR: 'France', GA: 'Gabon',
  GB: 'England', GE: 'Georgia', GH: 'Ghana', GM: 'Gambia',
  GN: 'Guinea', GP: 'Guadeloupe', GQ: 'Equatorial Guinea',
  GR: 'Greece', GT: 'Guatemala', GW: 'Guinea-Bissau', GY: 'Guyana',
  HK: 'Hong Kong', HN: 'Honduras', HR: 'Croatia', HT: 'Haiti',
  HU: 'Hungary', ID: 'Indonesia', IE: 'Ireland', IL: 'Israel',
  IN: 'India', IT: 'Italy', JM: 'Jamaica', JO: 'Jordan',
  KE: 'Kenya', KG: 'Kyrgyzstan', KH: 'Cambodia', KM: 'Comoros',
  KN: 'Saint Kitts and Nevis', KW: 'Kuwait', KZ: 'Kazakhstan',
  LA: 'Laos', LC: 'Saint Lucia', LK: 'Sri Lanka', LR: 'Liberia',
  LS: 'Lesotho', LT: 'Lithuania', LU: 'Luxembourg', LV: 'Latvia',
  MA: 'Morocco', MD: 'Moldova', ME: 'Montenegro', MG: 'Madagascar',
  MK: 'North Macedonia', MN: 'Mongolia', MO: 'Macau', MR: 'Mauritania',
  MU: 'Mauritius', MV: 'Maldives', MW: 'Malawi', MX: 'Mexico',
  MY: 'Malaysia', MZ: 'Mozambique', NA: 'Namibia', NC: 'New Caledonia',
  NG: 'Nigeria', NI: 'Nicaragua', NL: 'Netherlands', NO: 'Norway',
  NP: 'Nepal', OM: 'Oman', PA: 'Panama', PE: 'Peru',
  PG: 'Papua New Guinea', PH: 'Philippines', PK: 'Pakistan',
  PL: 'Poland', PR: 'Puerto Rico', PT: 'Portugal', PY: 'Paraguay',
  RE: 'Reunion', RO: 'Romania', RS: 'Serbia', RW: 'Rwanda',
  SA: 'Saudi Arabia', SB: 'Solomon Islands', SC: 'Seychelles',
  SE: 'Sweden', SI: 'Slovenia', SK: 'Slovakia', SL: 'Sierra Leone',
  SN: 'Senegal', SR: 'Suriname', SV: 'El Salvador', SZ: 'Eswatini',
  TD: 'Chad', TG: 'Togo', TH: 'Thailand', TJ: 'Tajikistan',
  TL: 'East Timor', TM: 'Turkmenistan', TN: 'Tunisia',
  TT: 'Trinidad and Tobago', TW: 'Taiwan', TZ: 'Tanzania',
  UG: 'Uganda', US: 'United States', UY: 'Uruguay', UZ: 'Uzbekistan',
  VC: 'Saint Vincent and the Grenadines', VE: 'Venezuela',
  VN: 'Vietnam', WS: 'Samoa', ZA: 'South Africa', ZM: 'Zambia',
};

// Reverse map: 5sim name → ISO code
const REVERSE_MAP = {};
for (const [iso, name] of Object.entries(COUNTRY_MAP)) {
  REVERSE_MAP[name] = iso;
}

function isoTo5sim(isoCode) {
  return COUNTRY_MAP[(isoCode || '').toUpperCase()] || null;
}

function fiveSimToIso(fiveSimName) {
  return REVERSE_MAP[fiveSimName] || null;
}

function getCountryName(isoCode) {
  return COUNTRY_NAMES[(isoCode || '').toUpperCase()] || isoCode;
}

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
