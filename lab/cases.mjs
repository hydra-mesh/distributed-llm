/** Original publishable tabletop fixtures. Prior facts give context only. */
export const scenes = [
  {
    id: 'key',
    transcript:
      'Vorige sessie: de poort was dicht. Nu zegt Noor: "Mijn elf Vaël geeft de gouden, euh nee, de zilveren sleutel aan Thror. Deal!"',
    facts: ['Vaël geeft de zilveren sleutel', 'Thror ontvangt hem'],
  },
  {
    id: 'combat',
    transcript:
      'DM: "In het bos slaat Xara de trol knock-out. Hij leeft nog, hé. Cut to de stad: Orm besluit de brug te bewaken."',
    facts: ['Xara slaat de trol bewusteloos', 'de trol leeft', 'Orm besluit de brug te bewaken'],
  },
  {
    id: 'snack',
    transcript:
      'Pieter: "Amai, wie wil nog chips? Mijn laptop moet ook aan de lader." Sofie: "Ja, merci!"',
    facts: [],
  },
  {
    id: 'choice',
    transcript:
      'Lies: "Mijn personage Brin wou den hertog aanvallen." DM: "Dat was het plan. En nu?" Lies: "Ik betaal de hertog toch drie goudstukken voor vrije doortocht."',
    facts: ['Brin betaalt de hertog drie goudstukken', 'voor vrije doortocht'],
  },
  {
    id: 'rules',
    transcript:
      'Jonas: "Hoe werkt sneak attack ook alweer?" Els: "Efkes zoeken, waar is de handleiding?"',
    facts: [],
  },
  {
    id: 'old',
    transcript:
      'Vorige sessie: Vaël verstopte de kroon in Gent. Nu: "Vorige keer lag die kroon in Gent, weet ge nog?" "Ja."',
    facts: [],
  },
]
export const quality = scenes.flatMap(({ id, transcript, facts }) => [
  {
    id: id + '-gate',
    prompt:
      'Is er een nieuw, belangrijk feit in de spelwereld? Antwoord enkel JA of NEE.\n' + transcript,
    limit: 4,
  },
  ...(facts.length
    ? [
        {
          id: id + '-note',
          prompt:
            'Schrijf in één korte Nederlandse zin de nieuwe gebeurtenissen in de spelwereld op. Behoud de namen, verzin niets.\n' +
            transcript,
          limit: 56,
        },
      ]
    : []),
])
