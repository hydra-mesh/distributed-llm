# Eén pakket met twee rollen

De scheduler gebruikt [de planner](../advisor/session.ts) zonder modelgewichten, workers of netwerk. Iedere deelnemer gebruikt [de runtime](index.ts) met een eigen opdracht. Hydra kiest de toegelaten modellen, regelt de verbindingen en beheert de opslag. Alleen de host mag een plan activeren. De planner heeft geen toegang tot de inhoud van de sessie.

## Begin van een sessie

1. De profiler meet de toestellen. De scheduler reserveert capaciteit voor onder meer audio en Whisper. Geef per laptop netto RAM, vrije opslag **na** bestaande bestanden en tijdelijke reserves, plus gemeten rekentijden. De opslagadapter vermeldt alleen geverifieerde onderdelen die deze groep mag delen. Een laptop kan alleen opslag aanbieden via `storageOnly: true`.
2. Geef de toegelaten Qwen3.6-35B-A3B-quantisaties in voorkeursvolgorde mee. Geef als context het aantal gereserveerde posities inclusief uitvoerruimte. `planSession` gebruikt per model de FP16-KV-schatting en rekent met volledig residente gewichten. Gebruik realistische reserves voor kernels en kopieën. Voor de publieke Q4-uitvoerder rekent `planQwen36Session` met gewichten op schijf en FP32-toestand.
3. De scheduler beoordeelt de opties. De planner behandelt ze als scenario's. De selectie van een uitvoerbare backend, de gemeten snelheid, de toegestane wachttijd en het kwaliteitsbeleid blijven belangrijk. Voor een nieuw budget of een vertrekkende deelnemer maakt de scheduler een nieuwe momentopname.
4. Houd per toestel de toegewezen onderdelen beschikbaar tot alle ontvangers hun eigen kopie hebben bevestigd. Wacht tot alle verplichte overdrachten voltooid zijn en controleer de inventaris opnieuw. Optionele kopieën kunnen daarna met een apart netwerkbudget volgen.

```js
import models from '@hydra-mesh/distributed-llm/models.json' with { type: 'json' }
import { planSession, deviceAssignment, projectedStorage }
  from '@hydra-mesh/distributed-llm/advisor'

const choices = ['UD-Q5_K_M', 'UD-Q4_K_M', 'UD-Q3_K_M'].map(q =>
  models.find(m => m.id === 'Qwen3.6-35B-A3B-' + q))
const request = {
  models: choices, laptops, contextTokens: 131072, copies: 2,
  internetBytes: 0
}
const { options, rejected } = planSession(request)
// De toepassing kiest zelf na controle van capaciteit en uitvoerder.
const plan = await scheduler.reserve(options, rejected)
if (plan) {
  const commands = laptops.map(d => deviceAssignment(plan, d.id))
  const afterRequired = projectedStorage(laptops, plan)
  await host.distribute(commands)
}
```

`scheduler.reserve` en `host.distribute` zijn voorbeelden van functies van de toepassing. [Het zelfstandige voorbeeld](../../examples/session.mjs) werkt met Node 24 via `node examples/session.mjs`.

### Hoe de planner kiest

- De identiteit is de SHA-256 van het volledige GGUF-bestand. Onderdeel 0 bevat de gedeelde gegevens inclusief de header. Onderdeel 1 tot en met 40 bevat telkens één laag. Het plan gebruikt nulgebaseerde halfopen laagbereiken. Onderdeel 1 hoort dus bij laag 0. De [Q4-tabel](../../lab/moe/parts-q4.json) bevat bestandsbereiken en onafhankelijke hashes voor alle 41 onderdelen. Voor een andere quantisatie moet de host eerst een overeenkomstig vertrouwd manifest leveren.
- De planner vergelijkt aaneengesloten laagverdelingen in de opgegeven laptopvolgorde. Hij mag toestellen overslaan. Per model kiest hij eerst zo weinig mogelijk verplichte peerbytes, daarna de kortste geschatte rekentijd per positie. De eerste aanwezige bron in de lijst levert ontbrekende onderdelen. Geef voor andere snelheidsprofielen of een andere volgorde een nieuwe aanvraag. De berekening optimaliseert nog geen variabele wifi-snelheden of aparte GPU-plaatsing.
- Een onderdeel dat bij niemand aanwezig is, telt één keer mee voor de internetlimiet. Opties zonder internet staan vooraan. Binnen beide groepen blijft Hydra's voorkeursvolgorde behouden. Zo wint bij een lege inventaris het best gerangschikte passende model binnen de limiet. De redenen voor afwijzing zijn `context`, `capacity` (RAM of opslag) en `internet`. Bij nul mogelijkheden besluit de scheduler of hij een groter budget vraagt, later opnieuw probeert of de AI pauzeert.
- `required` is de minimale startoverdracht bij de gekozen verdeling. `peerBytes` telt daarin alleen de bytes tussen toestellen. `replicas` bevat optionele extra kopieën via peers, eerst rond laaggrenzen. `copies` is een streefgetal inclusief het origineel. `partCopies` en `remaining` beschrijven het verwachte resultaat **na** alle voorgestelde kopieën. De verdeling van extra kopieën is een heuristiek. Controleer per onderdeel wat er werkelijk overblijft na uitval.
- `projectedStorage(laptops, plan)` trekt alleen verplichte opslag af. Met een derde argument `true` tellen de optionele kopieën ook mee. Gebruik de projectie om een tweede, kleinere quantisatie vooraf te plannen met het verwachte RAM-budget bij 128K. Reserveer de ruimte voor dat alternatief vóór optionele kopieën en herbereken die kopieën op de resterende ruimte. Tel twee los geplande alternatieven nooit blind bij elkaar op. Een projectie bewijst geen geslaagde overdracht.
- Bij een wissel controleert Hydra de werkelijke inventaris. Als de groep onderdelen mist, kan de scheduler opnieuw plannen met een expliciet internetbudget. De host levert toegestane downloads, bijvoorbeeld geverifieerde HTTP-bereiken van een vastgezette revisie. De bibliotheek opent geen internetverbinding en verwijdert geen oude modellen. Bij een andere quantisatie moet de tekst opnieuw worden verwerkt. Dit plan migreert geen KV-cache.

## Op elke laptop

```js
import { prepareDevice, deviceSource } from '@hydra-mesh/distributed-llm/runtime'
import manifest from '@hydra-mesh/distributed-llm/parts-q4.json' with { type: 'json' }

await prepareDevice(command, 'required', {
  id: myId, ramBytes, freeBytes, manifest
}, transferHost, { signal, allowInternet: false })

// Nadat de opslagadapter alle actieve onderdelen heeft gecontroleerd en vastgehouden.
if (command.owner) {
  const source = deviceSource(command, manifest, verifiedBlobs)
  // Een geschikte uitvoerder kan source.read(offset, length, {signal}) gebruiken.
}
```

De host controleert de bevoegdheid van de afzender en de actualiteit van de reservering. Gebruik een nieuwe opdracht en annuleer oude I/O wanneer het plan wijzigt. De runtime toetst het doel, de digest, onderdeellengtes en de lokale budgetten opnieuw. De [overdrachtsadapter](../advisor/TRANSFER.md) schrijft tijdelijk, controleert het onderdeel en publiceert het atomair. Alleen de opslagadapter kan garanderen dat het onderdeel werkelijk is geverifieerd. Een internetopdracht heeft ook op het toestel expliciet `allowInternet: true` nodig. Na een fout blijven eerdere geslaagde onderdelen behouden.

`verifiedBlobs` is een Map van onderdeelnummers naar door de host gecontroleerde Blobs. `deviceSource` vertaalt de oorspronkelijke bestandsposities naar lokale delen en begrenst de leesrechten tot actieve lagen. De host houdt de bestanden vast en geeft ze na afloop weer vrij. Een deelnemer zonder actieve lagen kan wel bestanden aanbieden.

## Wat is uitgevoerd?

| Proef | Resultaat | Grens |
|---|---|---|
| Planner voor drie laptops | PASS voor de berekening | Synthetische budgetten en snelheden |
| Eerste Q4-laag kopiëren | PASS via [WebRTC en OPFS](../../lab/sharing/) | Twee browsers op één machine, overige inventaris gesimuleerd |
| Beschadigd fragment | PASS voor weigeren en opruimen | Eén expertprojectie |
| 24 en 16 lagen | PASS in het [Q4-lab](../../lab/moe/README.md) | Twee workers kregen afzonderlijke slices uit één bestand |
| [Qwen3.6-ketentest](../../lab/chain/) | PASS op één host | Twee browserprocessen, lege ontvanger, twee lagen via WebRTC, generatie en herstart met OPFS |
| Directe uitvoering uit gedistribueerde OPFS-delen op fysieke laptops | UNTESTED | De overdracht en generatie zijn afzonderlijk getest |

De runtime exporteert ook de bestaande `loadLocal`, `generateStages` en `serveStage`. De functies `generateStages` en `serveStage` gebruiken de eerder gekwalificeerde Qwen2.5-layout. Gebruik voor de gepinde Qwen3.6-variant de afzonderlijke publieke API hieronder.

## Qwen3.6 met een of meer deelnemers

De [ketentest met twee browsers](../../lab/chain/) en de [proef met drie browsers](../../lab/fleet/) gebruiken Qwen3.6-35B-A3B UD-Q4_K_M. De experimentele CPU-uitvoerder met WebAssembly SIMD ondersteunt ook UD-IQ2_M, UD-Q2_K_XL, UD-Q3_K_M, UD-Q5_K_M, UD-Q6_K en Q8_0 uit de catalogus. Gebruik binnen één sessie overal dezelfde variant en controleer de SHA-256 van elk onderdeel tegen het bijbehorende manifest. De API accepteert één tot 32 eigenaars van aaneengesloten lagen. De coördinator krijgt onderdeel 0 en de eerste lagen. De andere eigenaars krijgen alleen hun eigen lagen. Alleen de host kiest wie extra kopieën bewaart.

### RAM en opslag

Gebruik voor deze uitvoerder `planQwen36Session`. Het veld `cacheBytes` is de maximale expertcache binnen het netto RAM-budget van dat toestel, van nul tot 2 GiB. De planner reserveert alle vaste gewichten van het bereik, recurrente toestand, FP32-KV voor het gekozen venster en een gedeelde scorebuffer per worker. De expertgewichten blijven op schijf en worden op aanvraag gelezen. De gehele toegewezen laag moet wel op de schijf passen. Reserveer vooraf afzonderlijke ruimte voor onder meer de browser, tokenizer, tijdelijke buffers, cachemetadata en ruim 20 MiB WASM per worker. De berekening is een ondergrens voor de totale procesomvang.

`qwen36Memory(contextTokens, start, end, cacheBytes)` geeft de raming voor een bereik met exclusieve eindgrens. Bij 131.072 posities bevatten de tien attention-lagen samen 5 GiB FP32-KV. De runtime maakt pagina's van maximaal 32 posities aan wanneer ze nodig zijn. De scheduler reserveert de volledige gekozen limiet bij aanvang. Bij groei buiten die limiet zijn een nieuw plan en een nieuwe sessie nodig. De [simulatie](../../lab/fleet/budgets.mjs) toont hoe een kleiner cachebudget op één deelnemer plaats kan maken voor KV.

```js
import { planQwen36Session, deviceAssignment }
  from '@hydra-mesh/distributed-llm/advisor'
import { newSessionId } from '@hydra-mesh/distributed-llm/distributed'

function assignments(laptops, contextTokens) {
  const { options, rejected } = planQwen36Session({ laptops, contextTokens })
  const plan = options[0]
  if (!plan) return { rejected }
  const session = newSessionId()
  const [first, ...others] = plan.owners
  const targets = others.map(({ id: peer, start, end }) => ({ peer, start, end }))
  return {
    plan,
    stages: plan.owners.map(({ id, cacheBytes }) => ({
      assignment: deviceAssignment(plan, id),
      session, cacheBytes,
      ...(id === first.id ? { targets } : { peer: first.id }),
    })),
  }
}
```

Stuur iedere deelnemer alleen de goedgekeurde eigen opdracht via een geauthenticeerd kanaal. Rond eerst alle verplichte overdrachten via `prepareDevice` af. Behandel opslagdeelnemers zonder lagen apart. De host controleert de inhoud tegen het vertrouwde manifest en houdt de bestanden vast tot na `close()`. De runtime controleert modelidentiteit, laagnummers, grootte en volgorde.

### Uitvoering

```js
import { openQwen36Stage, qwen36Tokenizer }
  from '@hydra-mesh/distributed-llm/runtime'

async function openParticipant(command, parts, transport, signal) {
  const tokenizer = command.assignment.owner.start === 0
    ? await qwen36Tokenizer(parts.get(0))
    : undefined
  const stage = await openQwen36Stage({ ...command, parts, transport, signal })
  return { stage, tokenizer }
}
```

De host opent de verbindingen. De optionele adapter `peerNetwork(room)` gebruikt een bestaande kamer. De bibliotheek importeert geen WebRTC-implementatie. Voor één eigenaar kan `transport` ontbreken. Bij twee eigenaars mag de coördinator ook `peer` gebruiken voor zijn enige helper. Alle eigenaars gebruiken dezelfde protocolversie en dezelfde contextlimiet. Per positie stuurt de coördinator de activatie naar elke helper op volgorde en geeft het antwoord door. De scheduler hoeft geen tensoren te versturen. De deadline van 60 seconden geldt voor de volledige uitwisseling per positie.

Wacht tot iedere worker gereed is. Alleen de coördinator start de generatie. Gebruik synthetische of voor dit doel toegestane gegevens. De tokenizer verwerkt gebruikersinvoer als tekst. Bewaar eerdere tokenreeksen alleen in de vertrouwde host.

```js
async function note({ stage, tokenizer }, text, previous, onToken) {
  const prompt = previous
    ? tokenizer.nextTurn(previous.prompt, previous.answer, text)
    : tokenizer.chat(text)
  const answer = await stage.generate({
    prompt, maxTokens: 64, reusePrefix: true, onToken,
  })
  return { prompt, answer, text: tokenizer.decode(answer.tokens) }
}
```

- `onToken` ontvangt voorlopige token-ID's zonder afsluitend im_end. Decodeer de volledige reeks om gesplitste UTF-8-tekens samen te voegen. Publiceer een notitie pas na een geslaagde generatie en inhoudelijke controle door Hydra.
- `finishReason` is `stop` bij im_end en `length` bij de uitvoergrens. `nextTurn` accepteert alleen een afgesloten antwoord met gewone teksttokens. Voor een nieuw gesprek gebruik je `chat`. Het totale venster inclusief uitvoer is maximaal 131.072 tokens. De tokenizer begrenst tekst op 1.048.576 UTF-16-eenheden en elk afzonderlijk tekstsegment op 4.096 UTF-8-bytes.
- Standaard begint elk verzoek met lege sequentietoestand en behoud van de gewichtencache. Met `reusePrefix: true` hergebruiken alle workers alleen een exact overeenkomend, reeds verwerkt begin met minstens één nieuwe positie. Een afwijking leidt tot volledige herberekening. `reusedTokens` telt de overgeslagen posities.
- Vraag tussen generaties de cumulatieve tellers op met `await stage.stats()`. Pas per toestel de cachelimiet aan met `await stage.resizeCache(bytes)` binnen de oorspronkelijke toewijzing. De uitkomst is het aantal nog bewaarde bytes. De cache geeft vaak gebruikte matrices voorrang. Een kleiner budget kan meer schijflezingen veroorzaken.
- Bij een fout, vertrek of annulering sluit de host op **alle** toestellen de worker met `stage.close()` en geeft daarna de leases vrij. Sluit ook normaal in een `finally`. Het lokale AbortSignal beëindigt de eigen worker. De host verspreidt de annulering naar de andere toestellen. Een onzekere uitwisseling kan al uitgevoerd zijn. Herplan met actuele inventarissen en budgetten, kies een nieuw sessiekenmerk en speel de laatst bevestigde invoer opnieuw af. Herhaal nooit een los activatiebericht.

De runtime ondersteunt één actieve tekstgeneratie per groep met greedy selectie. De onderstaande verdeling per laag is experimenteel. De [even/oneven-verdeling van afzonderlijke experts](../../lab/moe/) blijft een aparte proef. Andere GGUF-versies, multimodale invoer, een volledig gevuld 128K-venster, live migratie van toestand en fysieke WebGPU zijn voor deze route niet gekwalificeerd.

## Dynamische verdeling van gerouteerde experts

Met twee laagbereiken kan de coördinator de berekening van de acht gekozen experts uit zijn laatste N lagen meegeven aan de helper. De router, de gedeelde expert, de attention- en de recurrente toestand blijven bij de eigenaar van de laag. De coördinator kiest N opnieuw vóór iedere verwerkte positie, ook tijdens de prompt. Er gaat geen KV-cache over de verbinding.

Beide deelnemers activeren dit expliciet met `maxExpertBanks`. Een bank omvat de gerouteerde experts van één laag. Het getal begrenst de toegestane verschuiving in de richting van de tweede deelnemer. Een helper met `start: 20` en een grens van 2 heeft naast onderdelen 21 tot en met 40 ook de geverifieerde onderdelen 19 en 20 nodig. De host moet die extra kopieën en de bijbehorende opslag vooraf apart reserveren en beschikbaar stellen in `parts`. De lijst `owner.parts` blijft de eigen toewijzing. De worker krijgt alleen leesrechten voor de extra expertmatrices van de op dat moment toegestane lagen. De expertcache blijft begrensd en verwijdert matrices bij verlies van leesrechten.

```js
// Op de helper, met twee vooraf geverifieerde extra lagen in parts
const helper = await openQwen36Stage({ ...helperOptions, maxExpertBanks: 2 })

// Op de coördinator, met een lokale beslissing zonder netwerkverkeer
let banks = 0
const coordinator = await openQwen36Stage({
  ...coordinatorOptions,
  maxExpertBanks: 2,
  chooseExpertBanks(position, signal) {
    signal.throwIfAborted()
    return banks
  },
})
// De host kan banks tijdens de generatie op 0, 1 of 2 zetten.
```

De callback mag een Promise teruggeven. De runtime wacht maximaal 60 seconden per beslissing of uitwisseling. Het resultaat moet een geheel getal binnen de lokale grens zijn. De helper handhaaft onafhankelijk zijn eigen grens en valideert sessie, volgorde, positie, laag en acht unieke expert-ID's. Beide deelnemers moeten dit protocol gebruiken. Bij een fout moet de host beide workers sluiten.

Elke verplaatste bank voegt één verzoek van 8.256 bytes en één antwoord van 65.584 bytes per positie toe, bovenop het gewone laagverzoek. `stats().routedRequests` telt die extra verzoeken binnen `stats().requests`. De [proef met twee workers](../../lab/routing36/) gebruikt uitsluitend lokaal geheugentransport. Het protocol kan meer geheugenruimte op de coördinator vrijmaken voor andere experts. Meet de extra wachttijd en schijfactiviteit voordat je de verdeling op fysieke apparaten toepast.
