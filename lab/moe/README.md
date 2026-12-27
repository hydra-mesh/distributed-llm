# Qwen3.6 35B met schijf en twee browserprocessen

Dit is een afzonderlijke onderzoeksproef voor één [gepinde UD-Q4_K_M](weights.json) met 40 lagen en tekstinvoer. Hij gebruikt dezelfde SIMD-projecties en peer-network-adapter als de bibliotheek. De normaal geïnstalleerde stage-API blijft beperkt tot Qwen2.5. Er is geen native proces nodig voor de browserberekening. Alleen het maken van de onafhankelijke referentie vereist llama.cpp.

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
