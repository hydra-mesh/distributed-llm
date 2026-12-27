# Qwen3.6 35B met schijf en twee browserprocessen

**Reikwijdte van WebRTC-metingen.** De WebRTC-proeven hier horen bij [peer-network f882dd3](https://github.com/hydra-mesh/peer-network/tree/f882dd3231aa9a0e4a4f491e0120bf4062e5c30e). De bibliotheek verandert snel. Hercontroleer berichtlimieten, time-outs, vertrekdetectie en doorvoer bij iedere nieuwe versie. De metingen op één machine voorspellen geen prestaties op een fysiek netwerk.

Dit is een afzonderlijke onderzoeksproef voor één [gepinde UD-Q4_K_M](weights.json) met 40 lagen en tekstinvoer. Hij gebruikt dezelfde SIMD-projecties en peer-network-adapter als de bibliotheek. De [publieke Qwen3.6-ketentest](../chain/) gebruikt nu dezelfde rekenkern via `openQwen36Stage`. De oudere `generateStages` blijft beperkt tot Qwen2.5. Er is geen native proces nodig voor de browserberekening. Alleen het maken van de onafhankelijke referentie vereist llama.cpp.

## Wat wordt verdeeld?

* **local** voert alle stappen in één Chromium-worker uit.
* **layers** geeft lagen 0–19 aan de coördinator en lagen 20–39 aan een tweede browser. De helper beheert zijn eigen attention en recurrente toestand. Elke positie kost één retour met 2048 FP32-getallen per richting en een header van 16 bytes.
* **experts** houdt attention, de router en de gedeelde expert bij de coördinator. Elke laag kiest acht van 256 experts. Even nummers blijven lokaal. De tweede browser verwerkt de geselecteerde oneven nummers gelijktijdig. Per laag met minstens één oneven keuze gaat één vector naar de helper. Voor iedere geselecteerde externe expert komt één afzonderlijke vector terug. Door de oorspronkelijke volgorde te behouden kan de proef exacte tokenreeksen vergelijken. Lokaal optellen op de helper zou de retour verkleinen en de FP32-optelvolgorde veranderen.

Beide processen krijgen toegang tot hetzelfde geverifieerde bestand op dezelfde Linux-machine. Een bereikcontrole in de worker weigert iedere leesactie buiten de toegewezen matrices. Dit bewijst geen fysieke scheiding of beveiliging tegen een onbetrouwbare deelnemer. Er is geen tweede kopie van het model. De WebRTC-verbinding gebruikt een lokale signaleringsrelay, zonder externe ICE-servers. De test start voor elke variant een nieuwe kamer en stopt bij een fout. Gebruik alleen vertrouwde testprocessen en vaste synthetische voorbeelden. Start deze Vite-omgeving uitsluitend op loopback.

## Geheugen en numeriek gedrag

Het GGUF-bestand bevat 733 tensors. Q4_K voor de gate- en up-projecties, Q5_K of Q6_K voor de down-projecties van de routeerbare experts. De [WASM-kern](../../scripts/kernel.ts) leest de gepakte gewichten rechtstreeks. De [loader](tensors.mjs) bewaart de eerste lezing van gewone matrices en losse embeddingrijen. De uitvoerprojectie wordt per tegel van maximaal 20 MiB verwerkt. Alleen de routeerbare expertmatrices hebben een LRU-limiet. De opgegeven cache is het totaal over de twee processen, gelijk verdeeld. Voor de beloofde RAM-grens van een echte toepassing moeten ook de buffers in gebruik, de browser, tijdelijke kopieën en de overige matrices worden meegenomen.

* `expertBytes` telt leesverzoeken aan het bestand. De kernel kan die uit zijn paginacache leveren. Dit zijn geen gemeten fysieke SSD-bytes.
* `hitBytes` telt vermeden leesverzoeken in de expliciete LRU. Samen moeten beide tellers 611.516.416 bytes per verwerkte positie geven. `allowedBytes` betreft de omvang van alle toegewezen tensors inclusief ongebruikte experts.
* `peakPssKiB` is de hoogste gemeten som van PSS per browser via CDP en Linux procfs, elke 500 ms. Korte pieken en de bestandscache van het besturingssysteem kunnen ontbreken. Pieken op verschillende tijdstippen zijn niet optelbaar.
* `bytes` telt activaties plus de eigen header, exclusief onderliggende protocoloverhead. `roundTripMs` omvat het werk op afstand en kan overlappen met lokaal werk.
* De [decoder](decoder.mjs) verwerkt één positie per stap met greedy selectie, 30 Gated DeltaNet-lagen en 10 gewone attentionlagen. Alleen tekst met gelijke posities op de rotatieassen. FP32 voor tussenresultaten en toestand. Het lab begrenst deze uitvoering tot 512 tokens. De catalogus rekent met FP16-KV voor capaciteitsplanning. Die cijfers horen bij een andere instelling.
* De [native controle](reference.mjs) gebruikt de CPU, mmap zonder vastpinnen, drie threads, een vast chatsjabloon zonder denken en temperatuur nul. De telling gebruikt een kale tekstaanvulling. Het modelbestand overschrijdt de RAM-limiet. De proef laat het OS de bestandspagina’s vervangen en schakelt de voorafgaande residentieschatting van de binding uit. Gebruik een geïsoleerde omgeving met een echte externe geheugenlimiet. Een RAM-disk zou extra RAM kosten. Het model hoeft geen anonieme swapruimte te gebruiken.

## Reproductie

Linux, Node 24, Python 3.11+, curl, Git en een recente Chromium van Playwright. Houd minstens 23 GB vrije **schijfruimte** voor de gewichten en extra ruimte voor de gereedschappen. De gewichten hebben de voorwaarden van [Qwen](https://huggingface.co/Qwen/Qwen3.6-35B-A3B) en de [conversie](https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF/tree/a483e9e6cbd595906af30beda3187c2663a1118c). Start in de repository.

```sh
npm ci
npx playwright install --with-deps chromium
mkdir -p ../models
python3 lab/moe/download.py ../models/moe.gguf
node lab/moe/run.mjs
CASE=correction MODES=layers node lab/moe/run.mjs
CACHE_MIB=0 MODES=local node lab/moe/run.mjs
```

De downloader controleert de totale SHA-256 en publiceert alleen het geverifieerde bestand. Een afgebroken download laat een .partial-bestand staan. Kies dan een nieuw doel of controleer en verwijder de eigen tijdelijke download. Geen automatische overschrijving. De browserproef verifieert het bestand opnieuw voordat er een browser opengaat. Elke uitvoering gebruikt de oorspronkelijke tokenizer-ID’s uit de vaste referentie. Een afwijkend token ten opzichte van llama.cpp geeft een niet-nul exitcode, ook wanneer beide browserprocessen onderling overeenkomen.

De volgende optionele opdrachten reproduceren de referentie in een aparte npm-map en de Nederlandse [D&D-gevallen](../dutch/cases.mjs). De node-llama-cpp-binding wordt niet als afhankelijkheid aan de browserbibliotheek toegevoegd.

```sh
npm install --prefix ../native node-llama-cpp@3.22.5
node lab/moe/reference.mjs > /tmp/reference.jsonl
REFERENCE=/tmp/reference.jsonl node lab/moe/run.mjs
SUITE=1 node lab/moe/reference.mjs > /tmp/nederlands.jsonl
CTX=131072 node lab/moe/reference.mjs > /tmp/reservering.jsonl
```

## Wat is hergebruikt?

[llama.cpp](https://github.com/ggml-org/llama.cpp/blob/3bc92c8914db251f1eab3c01feddd2162ec3a71c/src/models/qwen35moe.cpp) en de GGUF-kop beschrijven de berekening. De native [RPC-server](https://github.com/ggml-org/llama.cpp/blob/3bc92c8914db251f1eab3c01feddd2162ec3a71c/tools/rpc/README.md) is experimenteel en hoort niet op een open netwerk. [LLMlet](https://github.com/ktock/llmlet/tree/91a96978577295da086178e9e461922ed5af2ddd) demonstreert browser-RPC. Hydra behoudt het eigen peer-network en transporteert hier alleen de activaties. [wllama 4.1.0](https://github.com/ngxson/wllama/blob/334dd6b449006215d73f6597d35143a486aac088/cpp/wllama-context.h) weigert de combinatie van moe_disk en RPC-workers. De [upstream cache](https://github.com/ggml-org/llama.cpp/blob/08c00f2/docs/moe-cache.md) gebruikt devicegeheugen. Het schijfexperiment hier werkt op CPU zonder die combinatie.

[exo](https://github.com/exo-explore/exo/blob/a60b95698ca81737d367443674dd5563cbc9559b/src/exo/master/placement.py) is een nuttige referentie voor plaatsing op basis van topologie en reeds toegezegd geheugen. [KTransformers](https://github.com/kvcache-ai/ktransformers/tree/ae67a6b0d5b55a13d557dcd6ee5a8af20e8b7876) onderzoekt heterogene CPU/GPU-berekening. Resultaten van native clusters of lokale GPU’s zeggen hier weinig over de wachttijd op een wifi-netwerk.
## Meting met het volledige 35B-model

[Onafhankelijke referentie](results/reference.jsonl) · [Drie browseruitvoeringen](results/count.jsonl). Linux met AMD EPYC 9V45, vier CPU-equivalenten, 16 GiB cgroup-geheugen en geen swap. Chromium 161. De hele GGUF is vóór uitvoering gecontroleerd, SHA-256 `ac0e2c1189e055faa36eff361580e79c5bd6f8e76bffb4ce547f167d53e31a61`. De 22.134.528.992 bytes zijn 20,61 GiB. Geen RAM-disk, geen wijziging aan swap of systeembrede limieten.

**PASS voor de telproef.** De invoer telt elf tokens. Alle routes genereerden dezelfde zes ID’s als llama.cpp, inclusief de spaties en komma’s. Per proef zijn 16 posities, 640 lagen, 640 gedeelde en 5120 geselecteerde expertberekeningen uitgevoerd. De tabel geeft seconden vanaf het starten van de berekening na bestandscontrole en verbinding. Eerste ID omvat het on-demand lezen van gewichten. Eén meting per variant in tabelvolgorde, met een verse browser maar gedeelde OS-bestandscache. Gebruik deze tijden uitsluitend om de proef te reproduceren.

| Plaatsing | Eerste ID | Totaal | Piek-PSS per browser in MiB | Expertberekeningen | Retouren | Berichtbytes |
|---|---:|---:|---|---|---:|---:|
| Lokaal | 21,99 | 31,99 | 3881 | 5120 | 0 | 0 |
| Lagen 20 + 20 | 21,08 | 29,50 | 2053 / 1644 | 2560 / 2560 | 16 | 262400 |
| Even en oneven experts | 19,51 | 27,61 | 2938 / 744 | 2404 / 2716 | 638 | 27486176 |

Een cache van in totaal 1 GiB voorkwam lokaal 4,66 van 9,78 GB aan opgevraagde expertmatrices. Bij de laagverdeling was dit 4,62 GB, bij de expertverdeling 4,57 GB. De overige opgevraagde matrices besloegen samen 2,01 GB per proef. Het volledige bestand bleef op schijf beschikbaar. De piek-RSS van de native referentie bedroeg circa 15,8 GiB, inclusief resident gemapte bestandspagina’s. De twee meetmethoden en runtimes verschillen.

**Aanbeveling voor laptops.** Begin bij verdeling in aaneengesloten lagen en beheer de expertcache op elk apparaat afzonderlijk. De verdeling per expert gaf hier circa 105 maal het applicatieverkeer en bijna 40 maal zoveel afhankelijke retouren. Op één host overlapt het externe rekenwerk deels met lokaal werk. De kleine tijdverschillen bewijzen geen versnelling op wifi. Per extra milliseconde niet-overlappende vertraging zouden 638 retouren 638 ms toevoegen aan deze proef. Dat is een gevoeligheidsberekening, geen gemeten netwerkeffect.

## Taalproef op CPU met mmap

De [tweestapsproef](results/dutch.jsonl) en de [directe variant](results/direct.jsonl) gebruiken de **native** referentie met een nieuw venster van 512 posities per verzoek. De browsermetingen van de andere modellen gebruiken wllama met 2048 posities. De informatie in de gebruikersberichten, uitvoergrenzen en beoordelingsregels zijn gelijk. Verschillen in tokenizer, chatsjabloon, runtime en hardware blijven mogelijk. De fragmenten zijn vooraf geschreven en volledig synthetisch. De opgeslagen IDs en antwoorden zijn uitsluitend afkomstig uit deze proef.

| Instructie | Relevante fragmenten geselecteerd | Terecht overgeslagen | Feiten in opgevraagde tekst | Feiten na selectie | Volledig bruikbaar na selectie |
|---|---:|---:|---:|---:|---:|
| Eerst JA of NEE, los daarvan alle positieve notities opvragen | 2/5 | 5/5 | 11/12 | 3/12 | 1/5 |
| Direct de notitie of NEE | 5/5 | 5/5 | 10/12 | 10/12 | 3/5 |

De losse schrijfopdracht maakte vier goede teksten. Bij de sleutel schreef het model de handeling toe aan de DM en herhaalde het de ingetrokken overdracht. Vaël ontbrak. Bij Ors stond oude geschiedenis expliciet onder ‘Context’. Dit telt hier als correct gescheiden maar overbodig. De selectiestap liet de veerman, de oger en de overnachting weg.

Met de directe instructie schreef het model bij de sleutel “Miro ontvangt de zilveren sleutel.” Dat is correct en mist de gever Vaël. Bij het bergpad ontbrak dat de poort dicht blijft. De overige drie positieve notities voldeden volledig. De koffie, de terugblik, de regelvraag, de herhaling en de speculatie leverden elk NEE op. Deze variant werd na eerste resultaten ontworpen. Dezelfde tien voorbeelden zijn geen onafhankelijke eindtoets. De [rubriek](../dutch/README.md) is door AI toegepast. [Beoordelingen met digest](reviews.json) maken de interpretatie controleerbaar.

In deze opzettelijk krappe geheugenomgeving duurden afzonderlijke beslissingen mediaan 18,20 s, opgedragen teksten 140,71 s en directe verzoeken 27,39 s. Die laatste mediaan combineert vijf korte afwijzingen met vijf langere antwoorden. De vijf echte notities duurden 33,4–82,2 s. Dit is geen doorvoermeting voor laptops. Voor de volgende proef is de belangrijkste meting de vertraging van uitgesproken feit tot controleerbare notitie, terwijl de volgende spreker alweer praat.

```sh
SUITE=direct node lab/moe/reference.mjs > /tmp/direct.jsonl
node lab/moe/score.mjs lab/moe/results/dutch.jsonl lab/moe/results/direct.jsonl
```

## 131.072 posities reserveren

Met dezelfde 35B-gewichten op schijf accepteerde de native llama.cpp-binding [131.072 posities](results/allocation.jsonl). De twee korte controles met 11 en 39 invoertokens gaven dezelfde uitvoer als bij 512 posities. De tweede gaf de gecorrigeerde naam Daan. De native piek-RSS in deze run was 16.624.052 KiB inclusief bestandspagina’s. De limiet van het hele systeem was 16 GiB. Geen OOM-kill. Dit bewijst een werkelijke allocatie en generatie met de instelling. De context werd niet tot 131.072 gevuld, er is geen gemeten recall op die afstand. Afzonderlijk is een kleine [browserconfiguratie](../switch/) met Qwen3.5 4B op die capaciteit geopend.

## Extra controles in de browser

De [Nederlandse correctie](results/correction.jsonl) vroeg wie de sleutel kreeg. Alle drie de browserconfiguraties leverden de beide verwachte ID’s voor Daan. De invoer had 39 tokens, plus één teruggevoerde voorspelling. De laagverdeling gebruikte 40 retouren en 656.000 bytes. De expertverdeling gebruikte 1594 retouren en 64.463.776 bytes. De helper berekende 6272 externe experts over de 40 posities. Tijdens een deel van de expertproef liep ook een pakketinstallatietest. Gebruik deze reeks voor correctheid.

De [lokale telproef zonder expertcache](results/no-cache.jsonl) vroeg 9,78 GB aan expertmatrices op tegenover 5,12 GB met 1 GiB LRU. Dat is 47,6% minder aangevraagde bytes bij hetzelfde antwoord. De piek-PSS ging van 2560 naar 3881 MiB. Met de LRU duurde de berekening 31,99 s en zonder 42,27 s. Gewone matrices bleven in beide varianten beschikbaar. De OS-cache bleef aan. Houd bij het kiezen van een cache dus rekening met leesvolume én beschikbaar geheugen. De selectie van experts op een telvoorbeeld hoeft die van een vier uur durende campagne niet te voorspellen.

## Volledige Nederlandse opdracht via WebRTC

[De scène met Ors](results/wiki.jsonl) is uit de directe proef opnieuw uitgevoerd in twee onafhankelijke Chromium-processen, elk met twintig volledige lagen. De gebruikersvraag bevat een oude kroonroof en vlucht naar de Slikbaai als wiki-informatie. De actuele scène noemt de overgave aan de stadswacht in een haven zonder plaatsnaam.

> Ors geeft zich over aan de stadswacht in de haven.

Alle 14 uitvoer-ID’s komen overeen met de onafhankelijke referentie. De tekst bevat beide nieuwe feiten en geen oude plaatsnaam. De vastgelegde tokenizer leverde 138 invoertokens. Beide processen berekenden elk 3020 lagen en 24.160 geselecteerde experts. De 151 retouren telden 2.476.400 applicatiebytes. Samen vroegen de browsers 43,62 GB aan expertmatrices op door herhaald laden, terwijl de twee LRU-caches samen 48,72 GB aan herlezingen voorkwamen. Het eerste token kwam pas na 204,49 s en de hele aanvraag duurde 231,05 s. Functioneel PASS, op deze configuratie niet geschikt voor live notities. Er is geen prefix van een eerdere vraag hergebruikt.

```sh
REFERENCE=lab/moe/results/direct.jsonl CASE=wiki MODES=layers node lab/moe/run.mjs
```

## Hybride uitvoering met wisselende budgetten

De proef verdeelt twintig lagen per browser. Op toestel A blijven de attention, recurrente toestand, router en gedeelde expert van de eerste twintig lagen staan. Voor de laatste *k* van die twintig lagen berekent toestel B de acht gekozen experts uit de volledige groep van 256. B stuurt hun vectoren terug in de oorspronkelijke volgorde. A combineert ze met de routergewichten. Na laag 19 krijgt B zoals gewoonlijk de activatie voor laag 20. Dit kost 1 + *k* retouren per positie en één extra bevestiging bij iedere wijziging.

De toepassing levert de proef via [openFixture](client.mjs) drie functies.

- `openModel()` opent een door de toepassing gecontroleerde Blob. De toepassing houdt het bestand beschikbaar tot na `close()`. De rekenworker leest lokale slices synchroon. Een externe asynchrone opslagdienst moet eerst een lokale Blob beschikbaar maken.
- `request(bytes, signal)` verstuurt een binair bericht en levert één antwoord. De toepassing kiest de bestemming, autoriseert de verbinding en regelt het transport. De [testpagina](index.html) kan een bestaande WebRTC-adapter gebruiken of de bytes omhoog doorgeven. In die tweede proef stuurt het bovenliggende Playwright-proces ze door naar de andere browser. Base64 is alleen nodig voor die testbrug. De tellers meten binaire berichten vóór de verpakking.
- `chooseBanks(position, signal)` levert het door de host toegestane aantal externe expertgroepen. Gebruik hiervoor een lokaal beschikbare beslissing van de scheduler. Er hoeft geen netwerkverzoek per token naar de scheduler. De helper controleert een wijziging bij zijn eigen host voordat hij bevestigt. Bij een afwijkend plan, verkeerde volgorde, verlopen aanvraag of ontbrekend budget stopt de proef. Start beide workers in een nieuwe sessie na een fout.

Bij posities 4, 9 en 13 verandert het gesimuleerde netto budget van A. De testapplicatie kiest het passende scenario met de minste retouren. Beide workers wijzigen hun toegestane bestandsbereiken en verwijderen vervallen cache-items. De laaggrens blijft gelijk, dus de toestand en KV-cache blijven intact. Er gaan geen modelgewichten over het netwerk. Beide processen hebben hetzelfde bestand. Dit meet geen echte vrijgave van RAM op afzonderlijke laptops. Op die laptops moeten de betreffende gewichten ook beschikbaar zijn voordat B mag bevestigen.

Voor de [planner](../../src/advisor/README.md) geldt volledige residentie met FP16-KV. De browserproef gebruikt schijf en FP32-toestand. De synthetische budgetten sturen de proef en begrenzen geen fysiek geheugen. De scheduler blijft eigenaar van de reserveringen.

```sh
MODES=hybrid node lab/moe/run.mjs
ROUTE=host MODES=hybrid CASE=correction node lab/moe/run.mjs
```

## Technische quantisatiebenchmark

De native referentie accepteert de zeven gepinde quantisaties uit de [catalogus](../catalog/models.json). Gebruik een geïsoleerde CPU-omgeving met geheugenlimiet en de eerder beschreven native installatie. Geef het overeenkomstige lokale bestand mee. De volledige SHA-256 wordt gecontroleerd vóór het laden. Het browserlab in deze map gebruikt Q4. Het [seriële browserlab](../serial36/) test alle zeven varianten.

```sh
QUANT=UD-Q4_K_M MODEL=../models/moe.gguf SUITE=technical node lab/moe/reference.mjs
```

Twee vaste getalreeksen meten de tijd om de mapping te openen, de eerste generatie vanaf een lege context en de snelheid na het eerste token. De modelmapping blijft tussen beide proeven open. De context wordt opnieuw aangemaakt. De eerste tokenmeting begint na het openen van de context. RSS en page faults zijn proceswaarden sinds de start. De schijfcache kan warm zijn door de hashcontrole. Vergelijk alleen herhaalde metingen onder dezelfde omstandigheden. Hydra beoordeelt de inhoud van notities afzonderlijk.

## Gemeten resultaten bij herverdeling

[Hybride metingen](results/hybrid.jsonl) · [Native technische metingen](results/technical-q4.jsonl)

| Opdracht | Route | Posities | Retouren | Berichtbytes | Uitkomst |
|---|---|---:|---:|---:|---|
| Getalreeks | WebRTC | 16 | 43 | 2.032.274 | Zes token-ID’s gelijk aan llama.cpp |
| Nederlandse correctie | Via de testapplicatie | 40 | 67 | 2.425.874 | Beide token-ID’s voor Daan gelijk aan llama.cpp |

In beide proeven verschoof op positie 4 de verantwoordelijkheid voor 1.946.157.056 bytes aan expertgewichten naar B, op positie 9 bleef daarvan 486.539.264 bytes over en op positie 13 ging alles terug. B voerde daardoor 192 extra expertberekeningen uit. De 24 extra expertverzoeken en drie planwijzigingen verklaren het verschil met een vaste laagverdeling. De tests hadden verschillende invoer en dienen voor correctheid. De Nederlandse proef liep deels tegelijk met een installatietest.

De technische Q4-proef op de CPU opende het model in 33,32 s. De eerste tokens na het opzetten van elke context verschenen na 6,11 s en 7,92 s. De twee reeksen leverden respectievelijk 0,23 en 0,30 tokens/s na het eerste token. Dit is één uitvoering per invoer, met geheugenmapping vanaf schijf. In die proef zijn de zes andere quantisaties uitsluitend doorgerekend. Later zijn [echte expertmatrices in vier quantisaties](../quant36/) afzonderlijk getest.

## Alleen de eigen gewichten per worker

De [sessieplanner](../../src/runtime/README.md) berekende bij 14 en 10 GB synthetisch netto RAM, 512 posities en verschillende laagkosten een grens na laag 24. Voor de [uitvoeringsproef](results/shards.jsonl) kreeg elke worker alleen de eigen Blob uit het geverifieerde bestand. De eerste kreeg 13.603.952.608 bytes inclusief gedeelde gegevens, de tweede 8.530.576.384 bytes. De som is exact de bestandsgrootte. De tweede leest vanaf een aangepaste basisoffset. Samen leverden ze de zes verwachte token-ID's in 16 stappen met 262.400 berichtbytes.

Beide testpagina's konden het lokale origineel openen voor het maken van de slices. Dit toont aan dat de rekenworkers zonder de overige gewichten functioneren. De [peer-overdracht](../sharing/) naar OPFS werd apart getest. De [gecombineerde proef](../chain/) gebruikt via WebRTC ontvangen bestanden. Uitvoering op fysieke toestellen moet nog worden gevalideerd.

```sh
python3 lab/moe/parts.py --hash ../models/moe.gguf > /tmp/parts-q4.json
cmp /tmp/parts-q4.json lab/moe/parts-q4.json
SHARDS=1 MODES=layers node lab/moe/run.mjs
```

De generator aanvaardt via `--quant` ook de andere gepinde Qwen3.6-varianten, elk met hun eigen bijbehorende GGUF. Zonder `--hash` controleert hij alleen de header en ontbreken de deelhashes. Gebruik voor overdracht altijd een vertrouwd manifest met deelhashes.
