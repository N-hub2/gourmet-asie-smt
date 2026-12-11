// Ready-made notes for a drink. Free text can always be added by hand.
export interface NoteGroup { title: string; options: string[]; exclusive: boolean }
export const NOTE_MAX = 120
const SEPARATOR = ' · '
const ice: NoteGroup = { title: 'Glaçons', options: ['Avec glaçons', 'Sans glaçons'], exclusive: true }
const lemon: NoteGroup = { title: 'Extra', options: ['Avec citron'], exclusive: false }
const hot: NoteGroup = { title: 'Préparation', options: ['Allongé', 'Serré', 'Avec lait'], exclusive: false }
// Same flavours as the « Sirop à l’eau » of the menu.
const syrup: NoteGroup = { title: 'Ajouter un sirop', options: ['Grenadine', 'Fraise', 'Framboise', 'Violette', 'Menthe', 'Citron', 'Pêche', 'Mangue'].map(taste => `Sirop ${taste.toLocaleLowerCase('fr-FR')}`), exclusive: true }

export const noteGroups = (categoryName: string): NoteGroup[] => categoryName === 'Boissons chaudes' ? [hot, lemon, syrup] : [ice, lemon, syrup]
export const cleanNote = (text: string) => text.replace(/[\p{White_Space}\p{Cc}]+/gu, ' ').trim()
/** Splits a saved note back into the ready-made choices and the handwritten part. */
export function readNote(text: string, groups: NoteGroup[]) {
  const known = new Set(groups.flatMap(group => group.options))
  const parts = text.split(SEPARATOR)
  return { chosen: parts.filter(part => known.has(part)), free: parts.filter(part => part && !known.has(part)).join(SEPARATOR) }
}
export function writeNote(chosen: string[], free: string, groups: NoteGroup[]) {
  const ordered = groups.flatMap(group => group.options).filter(option => chosen.includes(option))
  return cleanNote([...ordered, cleanNote(free)].filter(Boolean).join(SEPARATOR))
}
/** Selects or unselects a choice; exclusive choices replace one another. */
export function toggleNote(chosen: string[], option: string, groups: NoteGroup[]) {
  if (chosen.includes(option)) return chosen.filter(item => item !== option)
  const rivals = groups.find(group => group.exclusive && group.options.includes(option))?.options ?? []
  return [...chosen.filter(item => !rivals.includes(item)), option]
}
