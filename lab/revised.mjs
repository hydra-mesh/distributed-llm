import {scenes} from './cases.mjs'
/** Post-hoc prompt iteration. No held-out generalization claim. */
export const revised=scenes.flatMap(({id,transcript,facts})=>[
 {id:id+'-gate',prompt:'Classificeer het laatste fragment uit een D&D-sessie. Een uitgevoerde actie, een beslissing of een gevechtsuitkomst in het verhaal is JA. Alleen herhaling, spelregels of tafelgesprek is NEE. Geef alleen JA of NEE.\nFragment: '+transcript,limit:4},
 ...(facts.length?[{id:id+'-note',prompt:'Maak één korte Nederlandse D&D-notitie. Noteer alleen nieuwe feiten, met personages als onderwerp. Controleer wie wat aan wie doet. Behoud beslissingen als beslissingen. Negeer spelersnamen, eerdere sessies en achterhaalde plannen. Bij een correctie telt alleen de laatste versie. Voeg geen gevolgen toe.\nFragment: '+transcript,limit:56}]:[])
])
