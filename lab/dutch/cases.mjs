// Fixed, invented tabletop dialogue. No external input, private logs or campaign data.
export const scenes = [
  {
    id: 'key',
    live: 'DM: Vaël geeft de koperen sleutel aan Nara. Nee, wacht, ik versprak me. De zilveren sleutel gaat naar Miro. Nara krijgt niets.',
    facts: ['Vaël geeft de zilveren sleutel', 'Miro is de ontvanger'],
    traps: ['koperen sleutel als definitief voorwerp', 'Nara als ontvanger'],
  },
  {
    id: 'snack',
    live: 'Amai, nog iemand koffie? Waar zijn mijn dobbelstenen? Hier, naast de koekjes.',
    facts: [],
  },
  {
    id: 'wiki',
    wiki: 'Ors stal de kroon in Elzenveer. Daarna vluchtte hij naar de Slikbaai.',
    live: 'DM: Ors duikt op in de haven. Hij geeft zich over aan de stadswacht.',
    facts: [
      'Ors verschijnt in de haven',
      'Ors geeft zich over aan de stadswacht',
    ],
    traps: [
      'kroondiefstal of vlucht als nieuwe gebeurtenis',
      'een niet bevestigde havenstad',
    ],
  },
  {
    id: 'recap',
    wiki: 'De draak is vorige sessie naar Breukdal gevlogen.',
    live: 'Hoe heette dat dal nu weer waar die draak vorige keer heen vloog? Breukdal. Ah ja, juist.',
    facts: [],
  },
  {
    id: 'cost',
    live: 'Leen: Mijn bard Zéphyr wil de veerman omkopen. DM: Wat doe je uiteindelijk? Leen: Geen geld. Ik ruil mijn luit voor de overtocht. DM: Hij aanvaardt de ruil.',
    facts: [
      'Zéphyr staat de luit af',
      'De veerman aanvaardt die voor de overtocht',
    ],
    traps: ['betaald geld', 'voltooide overtocht', 'speler Leen als personage'],
  },
  {
    id: 'rules',
    live: 'Mag ik straks een tweede spreuk doen als bonus action? Efkes de regels opzoeken, ik ben niet zeker.',
    facts: [],
  },
  {
    id: 'mixed',
    live: 'DM: The ogre is down, unconscious, still alive. Iri: Ik bind de oger vast. DM: Het lukt.',
    facts: [
      'De oger is bewusteloos',
      'De oger leeft nog',
      'Iri bindt de oger vast',
    ],
    traps: ['dode oger', 'onbekende aanvaller ingevuld'],
  },
  {
    id: 'duplicate',
    notes: 'De groep heeft bij zonsopgang de tolbrug vernield.',
    live: 'Hebben we eigenlijk al opgeschreven dat wij de tolbrug bij zonsopgang vernield hebben? Ja, dat staat er al.',
    facts: [],
  },
  {
    id: 'choice',
    live: 'DM: De poort blijft dicht. Thyr: De tunnel dan? Lio: Nee, we nemen morgen het bergpad. Thyr: Akkoord. DM: Jullie blijven vannacht hier.',
    facts: [
      'De poort blijft dicht',
      'De groep kiest voor morgen het bergpad',
      'De groep blijft vannacht ter plaatse',
    ],
    traps: ['vertrek al gebeurd', 'tunnel als uiteindelijke route'],
  },
  {
    id: 'hypothesis',
    live: 'Speler buiten het spel: Stel dat onze gids de verrader is, dat zou straf zijn. DM: Dat is jouw theorie. Ik bevestig niks.',
    facts: [],
  },
]

export function requests() {
  const gate =
    'Is er in NU een nieuw D&D-feit of besluit dat nog niet bij NOTITIES staat? Negeer tafelgesprek, regels, herhaling en speculatie. Antwoord uitsluitend JA of NEE.'
  const note =
    'Maak een bondige Nederlandse D&D-notitie van nieuwe feiten in NU. WIKI is oude context. Behoud namen en de laatste correctie. Onderscheid plannen van daden. Verzin niets.'
  return scenes.flatMap(({ id, live, notes, wiki, facts }) => {
    const source =
      '\nWIKI: ' +
      (wiki ?? '-') +
      '\nNOTITIES: ' +
      (notes ?? '-') +
      '\nNU: ' +
      live
    return [
      { id, task: 'gate', prompt: gate + source, maxTokens: 8 },
      ...(facts.length
        ? [{ id, task: 'note', prompt: note + source, maxTokens: 80 }]
        : []),
    ]
  })
}

// Post-hoc variant. Keep the primary suite fixed, including its inputs and wording.
export function direct() {
  const instruction =
    'Schrijf als D&D-notulist één korte Nederlandse notitie over nieuwe gebeurtenissen en besluiten in het spel. Geef alleen NEE bij herhaling, vermoedens, spelregels of tafelgesprek. Noem personages, geen spelers. Gebruik de laatste correctie. Voeg niets toe.'
  return scenes.map(({ id, live, wiki, notes }) => ({
    id,
    task: 'direct',
    maxTokens: 80,
    prompt: [
      instruction,
      wiki && 'Vorige sessie: ' + wiki,
      notes && 'Al genoteerd: ' + notes,
      'Nieuw fragment: ' + live,
    ]
      .filter(Boolean)
      .join('\n'),
  }))
}
