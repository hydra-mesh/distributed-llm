# Qwen3.6 over drie browsers en herstel na vertrek

**Reikwijdte van WebRTC-metingen.** De WebRTC-proeven hier horen bij [peer-network f882dd3](https://github.com/hydra-mesh/peer-network/tree/f882dd3231aa9a0e4a4f491e0120bf4062e5c30e). De bibliotheek verandert snel. Hercontroleer berichtlimieten, time-outs, vertrekdetectie en doorvoer bij iedere nieuwe versie. De metingen op één machine voorspellen geen prestaties op een fysiek netwerk.

[Proef](run.mjs) · [Gedeelde testapplicatie](../chain/index.html) · [Native referentie](../moe/results/reference.jsonl)

De [ketentest met twee browsers](../chain/README.md) controleert opslaghergebruik na een browserherstart. Deze proef houdt drie workers open en gebruikt meerdere opdrachten om ook het hergebruik van gewichten en sequentietoestand te controleren.

## Meetresultaten

Beide proeven draaiden met het volledige model op één Linux-host met 16 GiB RAM en vier CPU-equivalenten. De proeven overlapten deels met elkaar en met de installatiecontrole. De tijden zijn afzonderlijke waarnemingen. Het verschil tussen de kolommen is geen versnelling door een groter venster. De [schijfproef](disk.jsonl) gebruikt de [gepinde runtime](https://github.com/hydra-mesh/distributed-llm/commit/6fe153a1ed6f124905e8a06e55e5183075e6e5a9). De [eerste run](results.jsonl) begon vóór de laatste aanpassingen voor gelijktijdige statusopvraging en langere tokenizerinvoer.

| Meting | Limiet 512 | Limiet 131.072 |
|---|---:|---:|
| Twee lagen, samen 1.120.586.496 bytes in 8.826 verzoeken | 73,09 s | 103,90 s |
| Eerste generatie inclusief 39 invoertokens | 179,65 s | 100,03 s |
| Herhaling met dezelfde workers | 118,37 s | 98,27 s |
| Eén nieuwe positie na 41 hergebruikte posities | 3,29 s | 3,63 s |
| Detectie van gecontroleerd vertrek en afbreken | 64,8 ms | 61,2 ms |
| Volledige lokale herberekening zonder transport | 101,76 s | 130,00 s |

In alle zes volledige generaties kwamen de uitvoer en de gestreamde tokens overeen met de referentie “Daan”. Elk toestel voerde uitsluitend de toegewezen lagen uit. De coördinator had bij de eerste opdracht in beide proeven 6,15 GB cachetreffers op 23,73 GB aan gevraagde expertmatrices, ongeveer 26%. Bij de herhaling was dat 6,56 GB. De [oudere run](../chain/results.jsonl) met dezelfde 38 lagen en 384 MiB expertcache had nul treffers voor dezelfde correctie.

## Uitvoeren

Gebruik Node 24, Playwright met Chromium en het [gepinde UD-Q4_K_M-bestand](../moe/weights.json) van 22.134.528.992 bytes. Reserveer daarnaast schijfruimte voor de drie tijdelijke profielen en ruim 1,12 GB aan OPFS-bestanden. Voer vanaf de hoofdmap uit.

```sh
npm ci
npx playwright install --with-deps chromium
npm run build:lib
MODEL=../models/moe.gguf node lab/fleet/run.mjs > /tmp/fleet.jsonl
```

De launcher controleert de SHA-256 van het model. Alleen A krijgt het bronbestand. De testapplicatie opent via `@hydra-mesh/peer-network` een WebRTC-verbinding met lokale signalering en geeft het transport aan de runtime mee. De proef gebruikt drie Chromium-processen op dezelfde machine. De profielen worden bij afsluiten opgeruimd.

## Wat de proef controleert

1. **Planning en overdracht.** Bij een contextlimiet van 512 tokens en synthetische RAM-budgetten van 21,2 GB, 700 MB en 700 MB kiest `planSession` de beschikbare Q4. Q5 en Q3 vereisen downloads en er is geen internetbudget. A krijgt de gedeelde gegevens en de eerste 38 lagen. B en C beginnen met lege opslag. Elke ontvanger krijgt één laag via `prepareDevice`, controleert de SHA-256 en opent het gepubliceerde OPFS-bestand opnieuw voor een tweede controle. De aanvraag- en bytetellers aan beide kanten moeten overeenkomen.
2. **Eerste en tweede opdracht.** A stuurt per positie een activatie naar B en geeft het resultaat door aan C. A kiest vervolgens het volgende token. Bij beide opdrachten moeten de invoer, het antwoord “Daan”, de uitvoertokens en de tokens uit `onToken` overeenkomen met de native referentie voor de Nederlandse correctie. De tweede opdracht gebruikt dezelfde workers en gewichtencaches met nieuwe sequentietoestand. Elke volledige opdracht omvat 41 posities, 82 retouren, 1.640 laagberekeningen en 13.120 aanroepen van gerouteerde experts.
3. **Vervolg.** A verlaagt zijn expertcache van 384 naar 192 MiB. De test voegt het afsluitende token toe aan de reeds verwerkte invoer en antwoordtokens. Met `reusePrefix` moeten de drie workers samen precies één extra positie verwerken. A moet 41 hergebruikte tokens melden. Deze stap controleert werkbesparing en streaming. Er is geen native referentie voor het extra voorspelde token.
4. **Vertrek tijdens een opdracht.** Nadat A voor ten minste één nieuwe positie beide antwoorden heeft ontvangen, verlaat B de kamer via `room.leave()`. A moet het vertrek waarnemen en de lopende generatie moet mislukken. De host sluit alle workers en verbindingen.
5. **Lokale herstart.** De host geeft A in dit scenario een nieuw RAM-budget van 23 GB. De planner kan nu alle lagen aan A toewijzen. A opent de oorspronkelijke bestanden met een nieuw sessiekenmerk zonder transport en verwerkt de volledige Nederlandse opdracht opnieuw. Dezelfde referentiecontroles gelden. Het herstel vereist hier het volledige bronbestand en een passende nieuwe toewijzing.

## Meetregels

Een geslaagde proef schrijft vijf JSON-regels met de fasen `cold`, `warm`, `prefix`, `lost` en `local-replay`. De tellers in `stats` zijn cumulatief per worker. Trek voor de tweede opdracht de eerste meting af. `expertBytes` en `hitBytes` meten hoeveel expertgegevens de applicatie opvroeg bij de bestandslezer en hoeveel ze uit de eigen cache haalde. De fysieke schijfactiviteit hangt ook af van de bestandscache van het besturingssysteem. De generatietijden omvatten de promptverwerking. De tijd in `lost` loopt van het verzoek om B te laten vertrekken tot de bevestiging van vertrek en de fout van de lopende opdracht.

De RAM-budgetten zijn invoer van de planner. De browserworkers lezen expertgewichten op aanvraag vanaf schijf. De proef meet geen afzonderlijke laptops, echte wifi of de snelheid van een volle 128K-context. Het vertrek is een gecontroleerde afmelding. Een stilgevallen verbinding kan een langere detectietijd hebben.

## Planningsproef voor groeiende context

Voer na de pakketbuild `node lab/fleet/budgets.mjs` uit. Deze [aparte simulatie](budgets.mjs) gebruikt de publieke `planQwen36Session` voor de FP32-runtime met expertgewichten op schijf. De host geeft na aftrek van eigen overhead A, B en C respectievelijk 7,8 GB, 500 MB en 750 MB netto RAM. A bezit de volledige Q4. B en C hebben ieder 700 MB schijfruimte.

| Contextlimiet | Expertcache A / B / C in MiB | Lagen A / B / C | Over te dragen |
|---:|---:|---:|---:|
| 512 | 384 / 384 / 384 | 40 / 0 / 0 | 0 |
| 131.072 | 384 / 384 / 384 | Past niet | Geen plan |
| 131.072 | 384 / 384 / 128 | 38 / 1 / 1 | 1.120.586.496 bytes |
| 131.072 na geplande overdracht | 384 / 384 / 128 | 38 / 1 / 1 | 0 |

De laatste laag heeft bij 131.072 posities 512 MiB aan KV-toestand nodig. Door op C de expertcache te verkleinen, komt de berekende RAM-behoefte op C uit op 706.570.240 bytes. De scheduler kan die onderdelen al bij de start laten ophalen. De projectie met `projectedStorage` moet de host na overdracht vervangen door de werkelijke geverifieerde inventaris. Voor de nieuwe laagverdeling is een nieuwe sessie nodig. De simulatie controleert de capaciteit en de overdrachtstaken zonder modeluitvoering.

## Dezelfde proef met het schijfbudget

```sh
FLEET_DISK=1 MODEL=../models/moe.gguf node lab/fleet/run.mjs > /tmp/disk.jsonl
```

Deze variant toetst eerst dat drie caches van 384 MiB samen met de gereserveerde toestand geen geldig plan opleveren op de gegeven toestellen. Daarna gebruikt de test de kleinere cache van C en voert de drie opdrachten uit met de echte modelonderdelen. Na het vertrek krijgt A in het herstelscenario 8,5 GB netto RAM. De softwarelimiet van 131.072 posities geldt voor iedere deelnemer. De korte correctie vult daarvan 41 posities. Deze proef meet de reactie op een ander budget en de uitvoering van het resulterende plan. Ze meet geen verwerking van 131.072 tokens.

Voor de afzonderlijke langecontextcontrole volstaat `QWEN36_LONG=1 node --test tests/qwen36-context.test.mjs`. De test schrijft voor één attention-laag alle 131.072 posities in de echte KV-structuur en berekent de uitvoer van één head op de laatste positie. De andere negen attention-lagen en de overige modelberekeningen worden in die test niet uitgevoerd.

## Integratie en grenzen

| Onderdeel | Status | Bewijs |
|---|---|---|
| Qwen3.6 UD-Q4_K_M op CPU | PASS | Geverifieerde gewichten, Nederlandse correctie en vergelijking met llama.cpp in Chromium 161 op Linux |
| Groepsverdeling | PASS op één host | Drie eigen profielen met geverifieerde bestanden en 38, 1 en 1 lagen |
| Hergebruik | PASS op één host | 41 behouden posities, één nieuwe positie na het verkleinen van de cache |
| Herstel | PARTIAL | Gecontroleerd vertrek en volledige herberekening met een nieuw budget. Geen migratie van KV of herstel na stille netwerkuitval aangetoond |
| Lange invoer | PARTIAL | Tokenisatie, één attention-head en een korte modelrun met verhoogde limiet. Volledig gevuld modelvenster blijft UNTESTED |
| Live Nederlandse D&D-notities | FAIL voor deze opstelling | De korte correctie alleen al vraagt ruim anderhalve minuut. Geen kwalificatie voor livegebruik of inhoudelijke betrouwbaarheid |
| Andere 35B-quantisaties | UNSUPPORTED in deze uitvoerder | De planner kent zeven varianten. Andere layouts vereisen eigen verificatie en rekentests |
| Firefox en WebKit met dit 35B-model | UNTESTED | De afzonderlijke pakketproef met een klein model dekt deze browsers |
| Fysieke laptops en hardware-GPU | BLOCKED in deze omgeving | Herhaal over wifi en ethernet met gemeten geheugen, energiestand, gelijktijdige transcriptie en een sessie van meerdere uren |

### Overdracht aan Hydra

- **file-storage** levert geverifieerde inventarissen, tijdelijke schrijfruimte, atomaire publicatie en stabiele Blobs tot sluiting van de worker. De proef gebruikt een OPFS-testadapter. Controleer het [opslagcontract](../../src/advisor/TRANSFER.md) bij aansluiting van de eigen dienst.
- **peer-network** levert via de host een geauthenticeerde kamer en vertrekberichten. De [applicatie](../chain/index.html) installeert eerst een bestandsdienst, verwijdert die en gebruikt daarna de adapter voor activaties. Meet ook time-outs bij pakketverlies en slaapstand.
- **workload-scheduler** gebruikt de [RAM-planner](../../src/runtime/README.md), reserveert ruimte voor andere processen, geeft per toestel opdrachten en beslist bij uitval over pauzeren of herberekenen. De profiler levert metingen. Hydra bewaart de bevestigde transcriptie en beoordeelt de inhoud van de notities.
- **integration-tests** controleert de [vastgelegde resultaten](../../tests/qwen36-chain.test.mjs) bij elke normale testrun. Herhaal de zware browserproef afzonderlijk met het gepinde bestand. Test ook uitval van de enige bron, onvolledige lokale opslag en de tijd tot de eerstvolgende bruikbare notitie.
