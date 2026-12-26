/** Fixed held-out scene and targets for the first two-level detail check. */
export const transcript = [
  'Vorige sessie: de kaart lag in Gent.',
  'DM: "Bij de haven geeft Sira de kaart aan Jef, sorry, aan Nox."',
  'Leen: "Wacht, mijn pizza is daar. Wie moet er nog cola?"',
  'DM: "Meanwhile, in de toren: de wachter slaapt nog."',
  'Tom: "Mijn dwerg Bor besluit morgenvroeg de bel te luiden."',
].join(' ')

export const targets = {
  compact: ['Sira geeft de kaart aan Nox'],
  full: ['Sira geeft de kaart aan Nox', 'bij de haven', 'Bor besluit de bel te luiden', 'morgenvroeg'],
}
const instruction =
  'Schrijf in het Nederlands. Gebruik alleen nieuwe feiten uit de spelwereld. Behoud de namen en de laatste correctie. Voeg niets toe. '
export const detail = [
  {
    id: 'compact',
    prompt: instruction + 'Eén zin van maximaal tien woorden over de overdracht, zonder locatie.\n' + transcript,
    limit: 40,
  },
  {
    id: 'full',
    prompt: instruction + 'Twee zinnen. Noem de overdracht met locatie en de beslissing met tijdstip.\n' + transcript,
    limit: 80,
  },
]
