// "SViolinSusVB-Quiet" is a solo violin, sustained with vibrato, quiet. "KS" has all ways to play in one, each with a key that chooses it.
const vscoWords: [RegExp, string][] = [
  [/^SViolin/, 'Solo violin'], [/^ViolinEns/, 'Violins'], [/^ViolaEns/, 'Violas'], [/^CelloEns/, 'Cellos'], [/^Contrabass/, 'Double basses'], [/^FHorn/, 'French horn'], [/^VSUpright1/, 'Upright piano, second'], [/^GM-StylePerc/, 'Percussion kit'],
  [/HarmonMute/, ', harmon mute'], [/StraightMute/, ', straight mute'], [/Mute/, ', muted'], [/SusNV|NV/, ', sustained without vibrato'], [/Sus(Vib|VB)/, ', sustained with vibrato'], [/ExpVib/, ', expressive vibrato'], [/Vib/, ', vibrato'], [/Sus/, ', sustained'],
  [/Stac/, ', staccato'], [/Spic/, ', spiccato'], [/Pizz/, ', pizzicato'], [/Trem/, ', tremolo'], [/Rolls/, ', rolls'], [/(Loud|Quiet)Pedal/, ' pedals, $1'], [/^Organ(?=Loud|Quiet)/, 'Organ, '], [/-Quiet/, ', quiet'], [/-KS/, ', every way to play'],
]
export function vsco(name: string): string {
  const words = vscoWords.reduce((s, [from, to]) => s.replace(from, to), name).replace(/([a-z])([A-Z])/g, '$1 $2')
  return words.charAt(0) + words.slice(1).toLowerCase()
}

// The SFZ files of VSCO 2 at the version below. The names are written here because GitHub answers few questions about what a repository
// holds, and counts all that come from Cloudflare together.
const vscoFiles = `
  BassoonStac BassoonSus BassoonVib CelloEns-KS CelloEnsPizz CelloEnsSpic CelloEnsSusVib CelloEnsSusVib-Quiet CelloEnsTrem Clarinet-KS ClarinetStac ClarinetSus
  Contrabass-KS ContrabassPizz ContrabassSpic ContrabassSusNV ContrabassSusVB ContrabassSusVB-Quiet ContrabassTrem FHornMute FHornStac FHornSus Flute-KS FluteExpVib
  FluteStac FluteSusNV FluteSusVib GM-StylePerc Glockenspiel Harp Marimba OboeStac OboeSusNV OboeSusVib OrganLoud OrganLoudPedal OrganQuiet OrganQuietPedal PiccoloStac
  PiccoloSus SViolin-KS SViolinPizz SViolinSpic SViolinTrem SViolinVib SViolinVib-Quiet Timpani TimpaniRolls TromboneStac TromboneSus TromboneVib TrumpetHarmonMuteSus
  TrumpetStac TrumpetStraightMuteSus TrumpetSus TrumpetSusVib Tuba-KS TubaStac TubaSus TubularBells UprightPiano VSUpright1 ViolaEns-KS ViolaEnsPizz ViolaEnsSpic
  ViolaEnsSusVib ViolaEnsSusVib-Quiet ViolaEnsTrem ViolinEns-KS ViolinEnsPizz ViolinEnsSpic ViolinEnsSusVib ViolinEnsSusVib-Quiet ViolinEnsTrem Xylophone`.trim().split(/\s+/).map(name => `${name}.sfz`)

// Collections on the web that anybody may use, also in a film.
export const free = [
  { name: 'VSCO 2 Community Edition', about: 'an orchestra: strings, woodwinds, brass, piano, harp, organ and percussion', licence: 'CC0, free for any use', url: 'https://github.com/sgossner/VSCO-2-CE', repository: 'sgossner/VSCO-2-CE', version: '6dd651d55dde97fd4028699be9d4481f26917891', read: vsco, files: vscoFiles },
]

export type Free = (typeof free)[number]
export const addressIn = ({ repository, version }: Free, path: string) => `https://raw.githubusercontent.com/${repository}/${version}/${path.split('/').map(encodeURIComponent).join('/')}`
