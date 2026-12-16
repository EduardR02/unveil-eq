// The original Shangri-La has the tall cups; the Jr uses the rounder Susvara shape.
const eggShaped = /^HIFIMAN (?:(?:Ananda|Arya|Edition X[SX]?|HE1000(?:se)?)(?: |$)|(?:Audivina|Jade II|Shangri-La)$)/i

export function headphoneFamily(name: string) {
  if (eggShaped.test(name)) return 'hifiMan'
  if (/^Sennheiser HD ?(?:580|58X|600|650|660(?: ?S2?)?|6XX)(?: |$)/i.test(name)) return 'hd600'
  if (/^Sennheiser HD ?(?:800S?|8XX)(?: |$)/i.test(name)) return 'hd800'
  if (/^Beyerdynamic DT ?(?:770|880|990)(?: |$)/i.test(name)) return 'dt770'
  if (/^Apple AirPods Max(?: |$)/i.test(name)) return 'airPodsMax'
  return 'generic'
}
