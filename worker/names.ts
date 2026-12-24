import { DataSet, englishDataset, englishRecommendedTransformers, pattern, RegExpMatcher } from 'obscenity'

// Scat is a singing style and Hooker a blues musician.
const words = new DataSet<{ originalWord: string }>().addAll(englishDataset)
  .removePhrasesIf(p => p.metadata?.originalWord === 'scat' || p.metadata?.originalWord === 'hooker')
  .addPhrase(p => p.addPattern(pattern`nazi`).addWhitelistedTerm('ashkenazi'))
  .addPhrase(p => p.addPattern(pattern`hitler`))
  .addPhrase(p => p.addPattern(pattern`|heil|`).addPattern(pattern`siegheil`))
  .addPhrase(p => p.addPattern(pattern`fag[g]ot`))
const listed = new RegExpMatcher({ ...words.build(), ...englishRecommendedTransformers })

// Joining whole words makes new ones ("bass hit", "a bit chill", "the illusion"),
// so across word breaks only look for terms that don't appear by accident.
const split = new RegExpMatcher({
  ...new DataSet().addPhrase(p => p.addPattern(pattern`fuck`).addPattern(pattern`nigger`).addPattern(pattern`nigga`)
    .addPattern(pattern`faggot`).addPattern(pattern`hitler`).addPattern(pattern`siegheil`).addPattern(pattern`pussy`)).build(),
  ...englishRecommendedTransformers,
})
// The matcher reads digits as letters and collapses repeats, so these need their own check.
const codes = /(?<!\d)1488(?!\d)|(?<![a-z])kkk(?![a-z])/i

const spelledOut = /(?<![\p{L}\p{N}])[\p{L}\p{N}](?:[^\p{L}\p{N}]+[\p{L}\p{N}](?![\p{L}\p{N}]))+/gu
// "A55" and "T17" are headphones, not leetspeak.
const modelCode = /(?<![\p{L}\p{N}])\p{L}\d+(?![\p{L}\p{N}])/gu
const join = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '')

export function allowedName(text: string) {
  const letters = text.replace(spelledOut, join), joined = join(text)
  return ![text, letters].some(t => listed.hasMatch(t.replace(modelCode, ' ')) || codes.test(t))
    && !split.hasMatch(joined) && !/(?<!\d)1488(?!\d)/.test(joined)
}
