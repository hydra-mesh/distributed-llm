# Eén pakket met twee rollen

De scheduler gebruikt [de planner](../advisor/session.ts) zonder modelgewichten, workers of netwerk. Iedere deelnemer gebruikt [de runtime](index.ts) met een eigen opdracht. Hydra kiest de toegelaten modellen, regelt de verbindingen en beheert de opslag. Alleen de host mag een plan activeren. De planner heeft geen toegang tot de inhoud van de sessie.

## Begin van een sessie

1. De profiler meet de toestellen. De scheduler reserveert capaciteit voor onder meer audio en Whisper. Geef per laptop netto RAM, vrije opslag **na** bestaande bestanden en tijdelijke reserves, plus gemeten rekentijden. De opslagadapter vermeldt alleen geverifieerde onderdelen die deze groep mag delen. Een laptop kan alleen opslag aanbieden via `storageOnly: true`.
2. Geef de toegelaten Qwen3.6-35B-A3B-quantisaties in voorkeursvolgorde mee. Geef als context het aantal gereserveerde posities inclusief uitvoerruimte. De planner gebruikt per model de FP16-KV-schatting en rekent met volledig residente gewichten. Gebruik realistische reserves voor kernels en kopieën. Het schijflab rekent met een andere cache en FP32-toestand.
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

De runtime exporteert ook de bestaande `loadLocal`, `generateStages` en `serveStage`. De functies `generateStages` en `serveStage` gebruiken de eerder gekwalificeerde Qwen2.5-layout. Gebruik voor de gepinde Qwen3.6-variant de afzonderlijke publieke API hieronder. De 35B-uitvoerder is experimenteel en heeft in deze proef maximaal 512 posities. Het maken van een sessieplan voor 131.072 posities is geen test met een gevuld contextvenster.

## Qwen3.6 met twee deelnemers

De [ketentest](../../lab/chain/) gebruikt het volledige Qwen3.6-35B-A3B UD-Q4_K_M-model. De API is experimenteel en werkt met vaste aaneengesloten lagen per opdracht. De host controleert bij het kiezen van een plan dat het **precies twee** uitvoerders heeft, met complementaire bereiken `[0, split)` en `[split, 40)`, hetzelfde model en hetzelfde venster. Een scenario uit de planner is geen automatische goedkeuring. Stel de schatting van volledig geladen gewichten apart van het werkelijke geheugenverbruik met schijf en FP32-toestand. Reserveer ruimte voor de browser, dense matrices, tijdelijke buffers, tokenizer en de afzonderlijke expertcache.

1. De host genereert één vers kenmerk via `newSessionId()` uit de export `/distributed`. Verstuur het samen met de goedgekeurde opdracht en de identiteit van de andere deelnemer via een geauthenticeerd kanaal.
2. Rond `prepareDevice` af en geef de bestandendienst vrij als die dezelfde berichtnaam gebruikt. Open uitsluitend geverifieerde Blobs per onderdeel. De runtime toetst de modelidentiteit, laagnummers, grootte en volgorde. De host controleert de inhoud tegen het vertrouwde manifest en houdt de bestanden vast tot na `close()`.
3. Voer op **beide** toestellen onderstaande functie uit. De tweede deelnemer installeert zijn antwoordfunctie automatisch. Wacht tot beide aanroepen zijn voltooid. De host kan de opdracht afbreken via het lokale AbortSignal. Communiceer de annulering ook naar de andere deelnemer.

```js
import { openQwen36Stage, qwen36Tokenizer }
  from '@hydra-mesh/distributed-llm/runtime'

async function openParticipant(assignment, peer, session, transport, parts, signal) {
  const tokenizer = assignment.owner.start === 0
    ? await qwen36Tokenizer(parts.get(0))
    : undefined
  const stage = await openQwen36Stage({
    assignment, peer, session, transport, parts, signal,
    cacheBytes: 384 * 2 ** 20,
  })
  return { stage, tokenizer }
}
```

Alleen de coördinator roept `generate` aan. De [tokenizer](tokenizer.ts) leest de gecontroleerde header van onderdeel 0. `chat` voegt het sjabloon voor één gebruikersbericht zonder denkfase toe. Tekst uit een transcript kan geen besturingstokens invoegen. `encode` is bedoeld voor kale tekstaanvulling. Gebruik alleen synthetische of voor dit doel toegestane gegevens.

```js
async function generateNote({ stage, tokenizer }, prompt) {
  const result = await stage.generate({
    prompt: tokenizer.chat(prompt),
    maxTokens: 32,
  })
  return {
    text: tokenizer.decode(result.tokens),
    finishReason: result.finishReason,
    elapsedMs: result.elapsedMs,
  }
}
```

`finishReason` is `stop` bij het afsluitende im_end-token en `length` als het antwoord de limiet bereikt. Lees desgewenst op beide toestellen `await stage.stats()` uit. Roep altijd in een `finally` op **elk** toestel `stage.close()` aan. Hiermee eindigt de worker en verwijdert de runtime zijn listeners. Houd de eigen kamer en de eventuele opslaglease apart bij. Een volgend verzoek gebruikt nieuwe workers met een nieuw gedeeld sessiekenmerk. De gecontroleerde bestanden en tokenizer kunnen beschikbaar blijven.

De protocolcontrole bindt elk bericht aan de identiteit van de andere deelnemer, de protocolversie, het sessiekenmerk, de laaggrens, de contextlimiet en de positie. De host blijft verantwoordelijk voor toestemming, authenticatie en selectie van vertrouwde deelnemers. Bij een netwerkfout kan de toestand al zijn veranderd. Herhaal geen afzonderlijk bericht binnen dezelfde generatie.

De implementatie ondersteunt één tekstsequentie, greedy selectie, CPU met WebAssembly SIMD en hoogstens 512 posities voor prompt plus uitvoer. De [verdeling van afzonderlijke experts](../../lab/moe/) blijft een aparte proef. Andere GGUF-versies, multimodale invoer, lange sessies, herstel van de toestand en WebGPU zijn voor deze route niet gekwalificeerd.
