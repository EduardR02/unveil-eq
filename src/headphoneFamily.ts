export function headphoneFamily(name: string) {
  if (/^Sennheiser HD ?(?:580|58X|600|650|660(?: ?S2?)?|6XX)(?: |$)/i.test(name)) return 'hd600'
  if (/^Sennheiser HD ?(?:800S?|8XX)(?: |$)/i.test(name)) return 'hd800'
  if (/^Beyerdynamic DT ?(?:770|880|990)(?: |$)/i.test(name)) return 'dt770'
  if (/^Apple AirPods Max(?: |$)/i.test(name)) return 'airPodsMax'
  if (/^Sony WH-?1000XM\d(?: |$)/i.test(name)) return 'wh1000xm'
  return 'hifiMan'
}
