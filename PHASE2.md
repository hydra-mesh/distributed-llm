# Fase 2 · technisch overdrachtsrapport

[Vervolgonderzoek met 35B en modelwissels](MOE.md) · [Installatie](README.md) · [Benchmark](https://hydra-mesh.github.io/distributed-llm/) · [Ruimte](https://hydra-mesh.github.io/distributed-llm/stage/) · [Metingen uit fase 1](REPORT.md)

**Advies.** Integreer de opslaginterface en lokale CPU-sessies in een afgeschermde Hydra-proef. Houd het transcript in het werkgeheugen van de toepassing en laat een mens de notities nakijken. Gebruik de verdeelde Qwen-uitvoering om capaciteit te testen. Er is geen bewijs voor een snelheidswinst op laptops, betrouwbare autonome notities of vijf uur foutloze werking.

**Latere uitbreiding.** De [Qwen3.6-ketentest](lab/chain/) gebruikt de nieuwe publieke functie `openQwen36Stage` voor de volledige UD-Q4_K_M met twee browsers. Het [vervolg met drie browsers](lab/fleet/) voegt een geheugenplan voor FP32, cachebeheer, hergebruik en lokale herstart toe. De beperkingen van de onderstaande oorspronkelijke Qwen2.5-adapter blijven gelden voor `generateStages`.

## Wat is aangetoond?

PASS geldt alleen voor de genoemde proef. PARTIAL betekent dat slechts een deel is aangetoond. FAIL betekent dat het criterium is gemist. BLOCKED vereist een ontbrekende voorziening. UNTESTED betekent dat geen proef is uitgevoerd. UNSUPPORTED betekent dat de implementatie dit niet aanbiedt.

| Onderdeel | Status | Bewijs en grens |
|---|---|---|
| Installatie via GitHub | PASS | [Vite-consument](tests/consumer.mjs), tijdelijke installatiemap, Node 24, TypeScript strict met NodeNext en bundler, productie onder /demo/, genereren uit lokaal bestand in drie browsers |
| Zelfstandige ESM | PASS | [JavaScript](examples/browser.html) en [TypeScript](examples/vite/), geen WASM-verzoek bij het openen, daarna werkende worker en WASM |
| Opslag | PASS | [OPFS-proeven](tests/storage-results.md), meerdere tabbladen, gebruiksrechten, herstel na onderbreking, gecontroleerde quota en een echte [opslagconsument](tests/storage-consumer.mjs) |
| Lokale CPU | PASS | [Meetreeks](tests/local.md), GGUF-bestand, cache, streaming, annuleren, herstart, contextgrens en prefixhergebruik |
| WebGPU | BLOCKED | Geen fysieke adapter in deze VM. Expliciete aanvraag gaf BACKEND. [SwiftShader](tests/results/gpu.jsonl) kon een generieke berekening uitvoeren en mist shader-f16. Geen GPU-inferentieclaim |
| Verdeelde CPU | PASS | Exacte 16 token-ID’s in dezelfde VM met één, twee en drie Chromium-processen, inclusief een helper zonder lokale gewichten |
| Herstel | PARTIAL | Uitval gedetecteerd en twee bevestigde tokens gecontroleerd bij hervatting op de coördinator. Hiervoor is voldoende lokale capaciteit vereist. Geen live KV-migratie |
| Notitiekwaliteit | FAIL | [Nederlandse correcties](lab/paired-scores.md) en [detailproef](REPORT.md) tonen ontbrekende en verdraaide feiten. Een geslaagde generatie zegt niets over feitelijke juistheid |
| Lange sessie | PARTIAL | 32.672 invoertokens verwerkt. 128K werkelijk gevuld, vijf uur continu en fysiek slaapstandherstel blijven UNTESTED |
| 20 GB en gemengde GPU-stages | UNSUPPORTED | Huidige selectieve adapter kent uitsluitend de specifieke 0,5B-layout. Geen algemene partitie van een willekeurig GGUF |
| Fysieke laptops en mobiele browsers | UNTESTED | De verbindingen liepen tussen onafhankelijke processen op dezelfde host |

## Architectuur en modellen

De lokale route gebruikt [wllama 4.1.0](https://github.com/ngxson/wllama/tree/334dd6b449006215d73f6597d35143a486aac088) met llama.cpp 08c00f2. Deze release was ook de npm-versie en upstream HEAD bij inspectie. Zij bevat afbreekbare downloads, checkpointinstellingen en optionele MoE-expertlezingen. Geen van die voorzieningen levert een extern uitvoerbaar interval van transformerlagen. De recentere [llama.cpp HEAD](https://github.com/ggml-org/llama.cpp/tree/a08d6ab729313aececdd998b2c803edce9600b87) is niet met de gepinde WASM gecombineerd.

De tweede route is een [beperkte CPU-adapter](src/distributed/README.md) met een eigen WASM-rekenkern. Hij leest dezelfde gekwantiseerde gegevens en controleert ieder gebruikt bereik. De toepassing levert getokeniseerde invoer, een communicatiekanaal en een plaatsing. De coördinator beheert embedding, projectie en greedy selectie. De werkers beheren alleen hun lagen en FP32-KV. De oude [ggml-RPC](rpc/) blijft een besloten vergelijkingsproef.

| Model | Lokale uitvoering | Verdeelde uitvoering |
|---|---|---|
| [Stories260K](stage/README.md), MIT | PASS, diagnostische JS-decoder | PASS, vijf lagen en automatische lokale herhaling |
| Qwen2.5 0.5B Instruct Q4_K_M, 491.400.032 bytes | PASS, nieuwe API | PASS, vaste geteste Qwen2-layout |
| Qwen2.5 0.5B Q5_K_M, Q6_K, Q8_0, FP16 | PASS in [fase 1](lab/precision.json) en in de nieuwe lokale API op Chromium | UNSUPPORTED door de nieuwe stage-adapter |
| Qwen3 0.6B Q8_0, 639.446.688 bytes | PASS, lokaal bestand in Chromium | UNSUPPORTED door de nieuwe stage-adapter |
| Qwen3.5 4B Q4_K_M, 2.740.937.888 bytes | PASS in [Chromium Actions](https://github.com/hydra-mesh/distributed-llm/actions/runs/52013172275), twee korte antwoorden | PARTIAL in historische besloten RPC, UNSUPPORTED door de publieke stages |
| Grotere dense modellen, MoE en andere meertalige modellen | UNTESTED met de nieuwe API | UNSUPPORTED door deze adapter |

[Bestandsrevisies en SHA-256](lab/models.json) · [GGUF-layout en templatehashes](lab/layers.json) · [Modelkaarten en licenties](lab/README.md). De Qwen3.5-conversie komt van Unsloth. Controleer gebruiksvoorwaarden vóór herdistributie. De bibliotheek levert geen Qwen-gewichten mee.

## Browsermatrix

Linux, AMD EPYC 9V45, vier CPU-equivalenten en een geheugenlimiet van 16 GiB. Headless Playwright. [Lokale meetgegevens](tests/local-results.jsonl). Korte Qwen2.5-correctie met twee threads, 2048 posities en FP16-KV. Tijd tot tekst begint na het laden. Eén waarneming per browser, zonder onderlinge rangschikking.

| Browser | Eerste tekst | Decode | Opslag en lokale annulering | Qwen met twee lokale stageworkers | Qwen via WebRTC |
|---|---:|---:|---|---|---|
| Chromium 161 | 1,89 s | 19,9 tok/s | PASS | PASS | PASS op dezelfde host |
| Firefox 162 | 1,72 s | 28,5 tok/s | PASS | PASS | UNTESTED |
| Playwright WebKit 27.2 | 1,81 s | 17,3 tok/s | PASS | PASS | UNTESTED |
| Safari, Edge, mobiel | — | — | UNTESTED | UNTESTED | UNTESTED |

**4B.** In de afzonderlijke Ubuntu-run met vier threads duurde laden 8,52 s. De eerste zichtbare tekst kwam na 9,94 en 8,09 s met 4,45 en 4,56 tok/s. De runtime rapporteerde 2603,5 MiB modelbuffers, 64 MiB aandacht-KV en 50,25 MiB recurrente toestand. Beide antwoorden kwamen overeen. Er was geen gemeten prefixhergebruik.

**KV en betrouwbaarheid.** Op het 0,5B-model gebruikte FP16 bij 2048 posities 24 MiB, q8_0 gebruikte 12,75 MiB en q4_0 gebruikte 6,75 MiB. Bij q4_0 veranderde de uitvoer door prefixhergebruik, al vóór annulering. Zonder cache keerde de koude uitvoer terug. Behoud FP16 als referentie. Bij 8256 prompttokens waren 8241 posities herbruikbaar. De tweede vraag leverde de juiste marker plus extra tekst. De eerste vraag miste de marker.

**Opslag.** De laatste OPFS-proef voor Q4 mat 5,32 en 5,97 s import, 2,59 en 2,70 s geverifieerd openen en 3,15 en 2,66 s initialisatie. De PSS-pieken van de browserprocessen waren 518 en 519 MiB. De native wllama-cache opende zonder herhashen in enkele milliseconden. Met verificatie waren de tijden vergelijkbaar. De onafhankelijke opslag biedt een vaste inhoudsidentiteit en beschermt actieve lezers. De toepassing beslist over downloaden en verwijderen. Geen automatische migratie, hervatting vanaf een bytepositie of globale wisactie.

## Selectieve uitvoering

[Oorspronkelijke meting](tests/results/qwen-stages.json) met de eerste fase-2-kernel. Vast telvoorbeeld uit [de RPC-referentie](rpc/results/alone.json), 19 prompttokens, 16 beslissingen, 34 doorlopen posities, capaciteit 128. De verwachte IDs zijn de 16 niet-lege uitvoerstukken uit de eerste lokale referentie, opgezocht in het GGUF-vocabulaire met de GPT-2-spatie- en newline-encoding. Geen bewering over gelijke logits. De twee-workerproef gebruikt afzonderlijke Blob-slices uit hetzelfde lokale bestand en controleert elke leesgrens.

| Processen | Lagen | Gelezen gewichten per eigenaar in MB | Laden | Eerste ID incl. laden | Totaal | Activatiebytes |
|---|---|---|---:|---:|---:|---:|
| 1 | 24 | 485,45 | 4,03 s | 10,65 s | 15,79 s | 0 |
| 2 | 12 / 12 | 364,18 / 121,27 | 3,10 s | 10,31 s | 16,19 s | 246.432 |
| 3 | 8 / 8 / 8 | 321,81 / 82,40 / 81,24 | 4,89 s | 11,27 s | 16,50 s | 492.864 |

Eén doorgang per configuratie. De lokale consumentenproef overlapte een deel van de eerste meting. De coördinator behoudt 238.239.232 bytes aan gedeelde gewichten. De derde eigenaar las uitsluitend **81.237.760 bytes** via WebRTC zonder persistente kopie. Elke toegewezen groep werd vóór uitvoering afzonderlijk geverifieerd. De twee andere eigenaren lazen selectief uit complete lokale bronnen. De coördinator leverde daarnaast de derde groep via de aparte leesdienst. Dit bewijst echte gedeeltelijke initialisatie. Een machine die alle bestanden al op schijf heeft, wint daardoor geen schijfruimte.

Een stap kost per helper 3620 bytes heen en 3628 terug. Bij drie processen waren er 68 afhankelijke retouren, 7,63 s wachten inclusief werk op afstand en 9,49 ms gemeten framing. Dit sluit WebRTC-overhead, setup en hertransmissie uit. De historische ggml-proef mat 615.436 bytes per stap met projectie op afstand en 10.958 met projectie lokaal. Dat protocol en de telmethode verschillen. [De oude vergelijking](rpc/README.md) blijft de zuivere meting van het projectie-effect.

Na sluiting van de derde browser duurde de eerste foutmelding 10,21 s bij een deadline van 10 s. Een nieuwe lokale werker laadde in 4,11 s en controleerde de bevestigde uitvoer in 7,44 s. De hervatte reeks bevatte geen dubbele tokens. Een afbreekproef met twee browsers eindigde binnen 6,73 ms na het signaal. Vrijgave van fysiek geheugen kan later plaatsvinden.

## Definitieve SIMD-kern

De [geoptimaliseerde versie](https://github.com/hydra-mesh/distributed-llm/commit/917c2de47bfb8225d17c56d78118f112c9786df6) verwerkt ook de gepakte Q5_0-, Q6_K- en Q4_K-rijen met SIMD. Per blok vergelijkt een [onafhankelijke scalaire test](tests/kernel.test.mjs) de bitindeling met exact representeerbare schaalfactoren. Voor echte tensoren verandert de volgorde van FP32-optellingen. De [vergelijking](tests/results/kernel-compare.json) met de vorige rekenkern gebruikt dezelfde invoervector, vijf opwarmingen en twintig afwisselend geordende metingen per variant in Node. De grootste absolute afwijking was 0,0000031, onder de grens van 0,00001. Voor één gate-matrix ging de mediaan van 4,45 naar 1,37 ms. Twee down-projecties gingen van 4,94 naar 2,35 ms en van 3,45 naar 1,07 ms. Deze drempel geldt uitsluitend voor de geteste vectoren. De regressie-eis voor de browser is exacte tokenovereenkomst.

[Metingen na optimalisatie](tests/results/qwen-simd.json) op dezelfde Linux-VM. Eén proef per plaatsing, volledig opnieuw initialiseren, geen weggegooide opwarming. Het geheugen is de piek van per browser gesommeerde Linux-PSS, elke 500 ms bemonsterd via CDP en procfs. De meting omvat browseroverhead en mist korte pieken. De algemene browsertests tonen aan dat terugwinning nog na dispose kan plaatsvinden.

| Processen | Laden | Eerste ID | Totaal | Bemonsterde piek-PSS per procesgroep in MiB | Rekentijd per eigenaar in s |
|---|---:|---:|---:|---|---|
| 1 | 3,91 s | 6,45 s | 9,08 s | 739 | 5,17 |
| 2 | 3,54 s | 6,07 s | 8,28 s | 584 / 292 | 2,45 / 2,17 |
| 3 | 4,86 s | 7,62 s | 10,05 s | 535 / 252 / 256 | 1,87 / 1,53 / 1,53 |

Alle drie gaven exact dezelfde 16 tokens als de referentie. De rollen, gewichtsbytes en verkeersvolumes bleven gelijk. In de driewegproef wachtte de coördinator 3,31 s op de helpers, inclusief hun werk. Het inpakken en controleren kostte 8,39 ms. De enige snellere tweedeling bewijst geen herhaalbare versnelling. Elke eigenaar had aantoonbaar minder gewichtengeheugen nodig. De 16 beslissingen omvatten 19 invoertokens en mogen niet als zuivere decodeersnelheid worden vergeleken met de lokale wllama-cijfers.

Met een expliciete stapdeadline van 2500 ms duurde detectie inclusief afwikkeling 3,61 s. De nieuwe lokale uitvoering laadde in 3,37 s, controleerde de twee bevestigde tokens in 2,61 s en leverde het eerste nieuwe token 6,11 s na herstart. Annulering duurde 5,38 ms bij de afzonderlijke onderbrekingsproef.

De [twee-workerproef](tests/results/qwen-workers-simd.jsonl) slaagde met een provider die uitsluitend de 121.273.344 toegewezen bytes van laag 12 tot en met 23 kon lezen. Chromium, Firefox en WebKit duurden respectievelijk 7,20, 8,82 en 7,08 s. Zie ook de [eerste versie](tests/results/qwen-workers.jsonl). Beide varianten gebruikten één tab en een communicatiekanaal in het geheugen.

## Integratie en overdracht

| Team | Nu bruikbaar | Nog te doen |
|---|---|---|
| file-storage | [Handlecontract](src/storage/), stabiele SHA-256-identiteit, een lease per open bestand, expliciet importeren en verwijderen | Koppel logische versies aan digests. Behoud de lease tot de laatste lezer sluit. Beheer geen tweede kopie en laat de gebruiker beslissen over wissen |
| peer-network | [Adapter](src/distributed/transport.ts) en [gewichtsbereiken](src/distributed/ranges.ts), 128 KiB per bericht, expliciete opzegging | Houd lidmaatschap en toestemming in de app. Rapporteer onzekere uitkomst en vertrek. Beproef congestie en herverbinden op echte wifi. Geen wijziging in peer-network nodig voor de geteste route |
| workload-scheduler | [Plaatsingscontract](src/README.md), onafhankelijke budgetten, exacte intervallen, toestanden en herhalingskosten | Kalibreer kosten per model en apparaat. Houd rekening met gedeeld RAM, afkoeling, Whisper en oude workers die nog verdwijnen. Plaatsing is pas actief na de eerste succesvolle doorgang |
| integration-tests | [Herhaalbare scenario’s](tests/qwen.mjs) met schemaVersion 1 en task llm-decoding, [lokale JSONL](tests/local-results.jsonl), [webmetingen](tests/results/bench-v2.json) | Voeg een aparte validator toe voor LLM-resultaten. De huidige transcriptieschema’s en WER zijn niet geschikt voor feitelijke kwaliteit. Bewaar geen echte prompts, activaties, uitnodigingen of uitvoer |

De npm-lock fixeert de gebruikte Hydra-integraties op brand `c9f92b88b07637e16685dc9c9f943505f96dd1e5`, device-profiler `98e2b55d3d061a8869cdb7c9d129d14b8ea25dfb` en peer-network `f882dd3231aa9a0e4a4f491e0120bf4062e5c30e`. De uitvoering importeert ze niet verplicht. [Historische richting](HISTORY.md) en [library-review](https://github.com/hydra-mesh/prompts/tree/main/library-review) vormden de basis.

Alleen ter vergelijking geraadpleegde revisies, zonder wijzigingen in die repositories.

| Bron | Revisie |
|---|---|
| audio-fusion | 6daa4dc4feeca9144a597feb6b330b07e4ca9e2f |
| benchmark-data | 805d613e7e497877f7a71b7d07328904c1ea8410 |
| brand | 2b4ed6146c396d471e48ac2e19c3777df293dff2 |
| device-profiler | e4cc722a24fe17f933b9f168d3f0cfff53259ab2 |
| file-storage | 2b8194da987256ef4e55bc83adcfd5376055b9cd |
| hydra | d83122f63f087cba23ec674ba024b6b8b34c205a |
| integration-tests | 4b417bb326857adc5ad41f2e168a8f51f10cddf4 |
| sander-van-damme/hydra | e9ed44318f97b095a4352b535125d9e78afc4cf7 |
| peer-network | 417eb567d9d34809d522dd0add0045004a953e23 |
| transcription | a8ad5d16f672908726d34e2fd3546afc3af7bef3 |
| workload-scheduler | f1e854e81617ecef71ad3d1d03cf4f8da4e0fb86 |

## Gelijktijdige belasting en praktijktest

De [nieuwe webproef](tests/results/bench-v2.json) verwerkte 113 synthetische audioframes. De grootste tussenruimte was 31,7 ms bij een doel van 20 ms. Dit is geen microfoonproef. In de [eerdere metingen](REPORT.md#protecting-the-session) zakte de mediane snelheid van vier LLM-threads van 30,79 naar 0,32 tok/s naast audio en Whisper. Twee LLM-threads haalden daar 12,53 tok/s. Een gelijktijdige 16 MiB-overdracht [halveerde ongeveer de snelheid](stage/README.md) van het kleinere diagnosemodel. Houd daarom voorlopig spraakcapaciteit vrij, meet de wachtrij en stel grote overdrachten uit. De proef met een tweede instantie staat hieronder.

Voor vrijgave zijn deze fysieke proeven nog nodig.

1. Herhaal met twee en drie laptops via ethernet en wifi. Vergelijk met één apparaat, leg per eigenaar browser, energieprofiel, vermogen, piekgeheugen, laaggrenzen en retourtijden vast. Controleer alle 16 IDs en test vertrek, slaapstand en een nieuwe generatie.
2. Gebruik een geïntegreerde en een discrete GPU. Vergelijk CPU, gedeeltelijke en volledige offload met werkelijk toegewezen buffers en adapteractiviteit. Test adapterverlies en herstel op CPU. WebGPU in de beperkte verdeelde route blijft UNSUPPORTED.
3. Laat vier tot vijf uur synthetische Nederlands-Vlaamse transcripties groeien met echte Whisper, audio en bestandsoverdrachten. Meet per venster gemiste deadlines, ASR-achterstand, geheugengroei, warm hergebruik en onthouden feiten. Stop bij ontbrekende budgetruimte of verkeerde uitvoer. Vraag de toepassing om ingrijpen bij een contextgrens.
4. Herhaal op Safari, Edge en mobiele apparaten met achtergrondtab, navigatie, warme herstart, handmatige schermlezer en zoom. Controleer of na een update alle worker- en WASM-versies bij elkaar passen. Een volledige visuele regressiebibliotheek en rollbackproef ontbreken.

## Teststrategie en herhaling

Startpunt [dc2c15f](https://github.com/hydra-mesh/distributed-llm/commit/dc2c15fbacc25d14fb24a1ca3b9050620eec1063), schone installatie, compiler, 11 tests en sitebuild geslaagd. De hoofdagent integreerde de onderdelen. Aparte agents beoordeelden opslag, lokale uitvoering en de publieke browserinterface. De review leidde onder meer tot controle van voortijdige einde-tokens in replay, zichtbare generatiegrenzen en strengere validatie van rapporten.

| Risico | Proef en criterium | Uitkomst |
|---|---|---|
| Verkeerde tensorinterpretatie | 512 gegenereerde blokken exact gelijk aan scalaire referentie, eerdere uitvoer behouden | PASS [rekenkern](tests/kernel.test.mjs) |
| Foutieve plaatsing | Exhaustief vergelijken, budget ±1 byte en meer ruimte mag een geldige oplossing niet uitsluiten | PASS [plaatsing](tests/placement.test.mjs) en [stageproeven](tests/distributed.test.mjs) |
| Dubbele uitvoering na netwerkverlies | Vertraagd antwoord A na start B, oude positie, verkeerde sessie of ongeldige FP32 | PASS voor afwijzing in simulatie. Geen automatische retry bij onzekere uitkomst |
| Overbelasting | 64 gelijktijdige aanvragen tijdens één geblokkeerde stap, alle geweigerd, daarna gezonde uitvoering, tellers weer op nul | PASS met gesimuleerde worker |
| Cache na crash | Afgebroken schrijfactie, tweede tab, quota, herstel en verwijdering met lease | PASS [opslag](tests/storage-results.md). Een WebKit-fout schreef een volledige achterliggende buffer. Exacte laatste slice en controle na schrijven toegevoegd |
| Mutaties | Oude generatie ten onrechte accepteren of ongeldig opslagbereik doorlaten moet tot rood leiden | PASS [lokale proeven](tests/local.md) en [opslagproeven](tests/storage-results.md) |
| Browserlevenscyclus | Worker beëindigen, uitval melden, herladen, uitvoer vergelijken en nul workers na sluiten | PASS voor geïnjecteerde fout en afbreken. Geen claim over fysiek GPU-verlies |
| Gebruik en toegankelijkheid | Toetsenbord, axe, 320/375/1280 px en vergrote tekst, geldige JSON na ongeldige invoer | PASS binnen [de webproef](src/bench/README.md) |
| Meetbetrouwbaarheid | Meet de vrijgave na terminate en verifieer dat er binnen vijf seconden geen workerdoelen overblijven | Eerste [workflow](https://github.com/hydra-mesh/distributed-llm/actions/runs/52012949474) FAIL bij directe telling. Na [correctie](https://github.com/hydra-mesh/distributed-llm/commit/45f18dc) PASS na 1,63–2,04 s |

Gebruik Node 24, Git en een schone checkout. De modeldownload is expliciet. De vergelijkende kernelproef vereist de Git-geschiedenis met commit 6ad51d1. Voer prestatieproeven afzonderlijk uit.

```sh
npm ci
npm run lint
npm run build
SEED=7441 CASES=5000 npm test
npx playwright install --with-deps chromium firefox webkit
node tests/browser.mjs
node tests/storage-browser.mjs
node tests/bench.mjs
python3 lab/fetch.py q4
node tests/kernel-compare.mjs
node tests/qwen.mjs
node tests/qwen-workers.mjs
node tests/local-browser.mjs chromium firefox webkit
node tests/bench-room.mjs
node tests/bench-suites.mjs
MODEL=../models/q4.gguf npm run consumer -- github:hydra-mesh/distributed-llm#917c2de47bfb8225d17c56d78118f112c9786df6
```

[Publieke site](https://hydra-mesh.github.io/distributed-llm/) · [webmetingen](tests/results/bench-v2.json). De eerste expliciete download met verificatie en opslag duurde 237,65 s. De tweede keer werd hetzelfde bestand in 2,42 s geverifieerd zonder nieuw downloadverzoek. De productieomgeving serveerde de worker en WASM van het projectpad. Isolatie was actief. De WebRTC-proef gebruikte de gepubliceerde client en een lokale signaleringsrelay, uitsluitend met hostkandidaten.

## Duurproef

De [eerste run](https://github.com/hydra-mesh/distributed-llm/actions/runs/52014610355) faalde ook lokaal. De volgende aanvraag wiste het tekstveld voordat de MutationObserver de vorige proef uitlees. [De reparatie](https://github.com/hydra-mesh/distributed-llm/commit/472a751) verwerkt de tekst- en rijmutaties in de oorspronkelijke volgorde en controleert expliciet het aantal overblijvende workers.

De [nieuwe proef](tests/results/soak-v2.json) gaf 30 identieke antwoorden van 40 tokens in 104,32 s, met twee CPU-threads, nul achterblijvende workerdoelen na 1,91 s, een mediaan van 21,99 tok/s en p95 van 3,63 s per generatie. De mediane PSS was 925 MiB voor proef 2–10, 800 MiB voor 11–20 en 801 MiB voor 21–30. Na vrijgave bleef 230 MiB over, na het sluiten van het tabblad 108 MiB. Dit is een begrensde stabiliteitscontrole. Herhaal met `MODEL=../models/q4.gguf TRIALS=30 node tests/soak.mjs`.

## Integratieproef met audiobelasting

Gebruik het [nieuwe harnas](tests/contention.mjs) na de build en het ophalen van Q4. Het gebruikt de publieke zelfstandige module, de bestaande `compete`-functie en de Whisper-instellingen uit [het lab](lab/README.md). De ffmpeg-opdracht vereist ondersteuning voor flite. Gebruik een lege map voor de audiocheckout.

```sh
git clone https://github.com/hydra-mesh/audio-fusion.git ../audio-fusion
git -C ../audio-fusion checkout 6daa4dc4feeca9144a597feb6b330b07e4ca9e2f
python3 lab/fetch.py whisper
npm install --prefix ../models @fugood/node-whisper-wasm@1.2.0-rc.3
ffmpeg -loglevel error -f lavfi -i "flite=text='The silver key is hidden in the castle. My friend will guard the bridge until dawn.':voice=slt" -ar 16000 -f f32le ../models/speech.pcm
ASR=1 node tests/contention.mjs
```

[Meetgegevens](tests/results/contention-v2.json) uit Chromium 161 op de Linux-VM. Eén opwarming, daarna steeds drie aanvragen in de getoonde volgorde. Twee LLM-threads, 56 invoertokens, maximaal 16 uitvoertokens, geen prefixhergebruik. Alle twaalf antwoorden van 13 tokens kwamen overeen. De eerste vier kolommen met metingen zijn medianen. PSS is de hoogste waarneming van de hele browser, elke 500 ms gemeten. De UI-kolom toont de grootste tussenruimte bij een timer van 20 ms.

| Belasting | Eerste tekst in s | Antwoord in s | Prefill tok/s | Decode tok/s | PSS in MiB | UI in ms |
|---|---:|---:|---:|---:|---:|---:|
| Alleen Qwen | 1,39 | 1,78 | 43,34 | 24,99 | 814 | 34 |
| Vier synthetische bronnen via audio-fusion | 1,30 | 1,72 | 45,95 | 24,08 | 819 | 54 |
| Tegelijk tweede instantie van dezelfde Q4 laden | 1,21 | 1,71 | 50,06 | 22,20 | 1829 | 28 |
| Mixer en Whisper Large V3 Turbo Q5_0 | 1,53 | 1,92 | 38,20 | 26,48 | 3009 | 127 |

Inclusief wachten op de tweede instantie duurde een aanvraag mediaan 2,77 s. Een tweede model met andere gewichten blijft UNTESTED. Behandel kleine snelheidsverschillen als ruis. Met alleen de mixer had 1 van 262 callbacks meer dan 40 ms tussenruimte. De p95 was 20,52 ms en de piek 42,66 ms. Met Whisper waren dat 3 van 287, p95 38,46 ms en piek 99,36 ms. Dit meet timing, geen hoorbare uitval.

**Realtime spraak FAIL in deze configuratie.** Eén onafhankelijke Flite-clip van 4,45 s vergde 136,14 s met twee Whisper-threads, circa 30,6 maal de audiolengte. De eerste 5,86 s overlapten met de mixer en de LLM. De browser bleef daarna open tot Whisper klaar was. Er is geen doorlopende wachtrij gemeten. Plan transcriptie op een aantoonbaar sneller apparaat of een snellere backend en meet de wachtrij voor en tijdens het genereren. Alleen het verplaatsen van de LLM garandeert geen realtime transcriptie.

## Vergelijking van zes GGUF-bestanden

[Local GGUF comparison](https://github.com/hydra-mesh/distributed-llm/actions/runs/52015606473) gaf PASS voor alle zes. [Rapport](tests/results/comparison.jsonl) en [laagindeling met hashes van de chatsjablonen](tests/results/layouts.json). Eén Ubuntu-runner, EPYC 9V74, Chromium 161, twee threads, FP16-KV, 2048 posities. Elk bestand is afzonderlijk geladen. Eerste tekst is gemeten vanaf de aanvraag. De modelbuffer is alleen het gewichtendeel van de runtime.

| Model | Bestand in bytes | Modelbuffer in MiB | Laden in s | Eerste tekst in s | Decode tok/s |
|---|---:|---:|---:|---:|---:|
| Qwen2.5 0.5B Q4_K_M | 491400032 | 462,96 | 1,97 | 1,71 | 28,93 |
| Q5_K_M | 522186592 | 492,32 | 2,01 | 1,64 | 29,58 |
| Q6_K | 650379104 | 614,58 | 2,28 | 1,54 | 23,38 |
| Q8_0 | 675710816 | 638,74 | 2,14 | 1,22 | 35,46 |
| FP16 | 1266425696 | 1202,09 | 3,48 | 7,37 | 6,66 |
| Qwen3 0.6B Q8_0 | 639446688 | 604,15 | 2,30 | 1,23 | 28,38 |

Alle bestanden leverden bij herhaling na annuleren en bij een nieuwe berekening zonder prefix hetzelfde eigen antwoord op. De hergebruikte prefix telde 71 tokens voor Qwen2.5 en 54 voor [Qwen3](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/tree/23749fefcc72300e3a2ad315e1317431b06b590a) (Apache-2.0). De modellen gebruiken verschillende sjablonen. Qwen3 reserveerde 224 MiB voor KV tegenover 24 MiB voor Qwen2.5. Geheugenplanning op grond van alleen het bestand zou dat verschil missen. Q8_0 was hier sneller dan Q4_K_M. Herhaal op het beoogde apparaat voordat je kiest. Deze korte proef vergelijkt geen taalvaardigheid. Roep voor elk bestand na `python3 lab/fetch.py qwen3` de bijbehorende test aan, bijvoorbeeld `LOCAL_MODEL=qwen3 node tests/local-browser.mjs chromium`. De volledige reeks staat in [de workflow](.github/workflows/precision.yml).

## Bestand en inferentie op dezelfde verbinding

[Proef](tests/qwen-bulk.mjs) met `BULK=1 node tests/qwen.mjs`, twee Chromium-processen, elk 12 Qwen-lagen op dezelfde VM. Beide overdrachten gebruikten de echte peer-network-bestandsdienst van de coördinator naar de helper met synthetische nulbytes. De ontvanger controleerde lengte en volgorde in het geheugen. Alle vier generaties leverden de 16 referentie-ID’s. De twee bestanden zijn volledig bevestigd. Tussen het eerste en laatste token is respectievelijk 63,25 en 63,50 MiB bevestigd. De overdracht begon na het laden en duurde 4,90 en 6,91 s.

| Overdracht | Eerste ID na laden in s | Volgende 15 IDs per s | Wachten in s | p95 retour in ms | Piek-PSS per browser in MiB |
|---|---:|---:|---:|---:|---|
| Geen | 2,54 | 6,10 | 2,32 | 82,74 | 581 / 300 |
| 128 MiB | 2,80 | 6,01 | 2,42 | 84,64 | 595 / 334 |
| 128 MiB | 3,02 | 5,57 | 2,68 | 129,94 | 593 / 324 |
| Geen | 2,59 | 5,90 | 2,49 | 146,50 | 594 / 319 |

De [meetgegevens](tests/results/qwen-bulk.json) betreffen 34 activatieverzoeken per ronde. De retourtijd omvat de berekening op de helper. De eerste ID kwam tijdens beide overdrachten later. De decodeersnelheden en retourtijden overlappen. Voor een algemeen advies over bandbreedte of prioriteiten zijn herhalingen via wifi nodig.

## Gevulde context en terugvinden van informatie

De [eerste run met vier threads](https://github.com/hydra-mesh/distributed-llm/actions/runs/52013772048) haalde 16.432 invoertokens. Daarna greep de workerlimiet van 900 s in. Deze proef blijft FAIL voor de hoogste stap. [De herhaling met twee threads](https://github.com/hydra-mesh/distributed-llm/actions/runs/52017399850) gaf PASS voor verwerking en cachetellers. De limiet was nu 3600 s per aanvraag. De standaardlimiet van de bibliotheek blijft 300 s. De proef veranderde meerdere instellingen en bewijst geen voordeel van twee threads.

[Volledige gegevens](tests/results/context.json), Ubuntu, EPYC 7763, Chromium, Qwen2.5 0.5B Q4_K_M, 32.768 posities en 384 MiB FP16-KV. De synthetische Nederlandse tekst groeide in één sessie. Telkens volgden twee vragen over een code aan het begin. De tijd in de derde kolom omvat de uitbreiding vanaf de vorige stap en het hele eerste antwoord. De vervolgvraag vroeg expliciet om alleen de code.

| Invoer eerste vraag | Invoer vervolg | Uitbreiding en antwoord in s | Hergebruikt bij vervolg | Eerste tekst vervolg in s | Decode vervolg tok/s | Code in vervolg |
|---:|---:|---:|---:|---:|---:|---|
| 2094 | 2096 | 65,22 | 2081 | 1,22 | 10,83 | Exact |
| 8254 | 8256 | 269,77 | 8241 | 3,34 | 4,08 | Met extra tekst |
| 16430 | 16432 | 551,70 | 16417 | 6,20 | 2,22 | Met extra tekst |
| 32670 | 32672 | 1802,37 | 32657 | 12,09 | 1,14 | Met extra tekst |

**Terugvinden op de open vraag FAIL.** Alle vier eerste antwoorden misten de code binnen de limiet van 24 uitvoertokens. De expliciete vervolgvraag leverde vier keer de code op, één keer exact. Bewaar dus de brontekst in de toepassing en controleer feiten apart. Voor 64K, 96K en 128K is bij dit model de trainingscontext ontoereikend. De [eerdere allocatie- en prefillproeven](tests/local.md) met 4B bewijzen geen bruikbare sessie op die lengtes. De nieuwe API is daar UNTESTED.

Herhaal met de workflow **Populated context and prefix reuse** op 32768 of met de volgende opdracht na het ophalen van Q4.

```sh
CTX=32768 THREADS=2 RECALL_TIMEOUT_MS=3600000 RECALL='[73,293,585,1165]' node tests/local-browser.mjs chromium
```

## GitHub Actions en oplevering

| Proef | Resultaat | Omvang |
|---|---|---|
| [Browser research](https://github.com/hydra-mesh/distributed-llm/actions/runs/52017394913) | PASS | Ubuntu, Windows en macOS Intel. Installatie, TypeScript, unit- en fuzztests, voorbeelden, build, drie browserengines, kamers en Pages. Linux controleert ook consument, OPFS en de herbouwde WASM |
| [Qwen library qualification](https://github.com/hydra-mesh/distributed-llm/actions/runs/52014582766) | PASS | Git-installatie van 917c2de, 5000 als CASES met seed 7441, gewichtsmanifest, drie engines, externe opslag, verdeelde processen, benchmark. [Eerste mislukking](https://github.com/hydra-mesh/distributed-llm/actions/runs/52012949474) opgelost door [begrensd wachten op workerafsluiting](https://github.com/hydra-mesh/distributed-llm/commit/45f18dc) |
| [Qwen3.5 4B](https://github.com/hydra-mesh/distributed-llm/actions/runs/52013172275) | PASS | Afzonderlijke korte CPU-proef op Ubuntu |
| [Bounded CPU endurance](https://github.com/hydra-mesh/distributed-llm/actions/runs/52014936044) | PASS | 30 lokale Qwen-generaties en de afzonderlijke herhaalde Stories-kamerproef |

De lintopdracht is de strikte TypeScript-controle. Er is geen afzonderlijke stijlcontrole. De [hercontrole op Pages](tests/results/hosted-simd.json) na de SIMD-wijziging leverde 16 correcte beslissingen in 10,53 s met twee processen en 34 retouren. Beide lokale proefrondes heropenden hetzelfde OPFS-bestand zonder download.

Belangrijke wijzigingen staan rechtstreeks op main. Zie [opslag](https://github.com/hydra-mesh/distributed-llm/commit/8d4b5f3), [lokale sessies](https://github.com/hydra-mesh/distributed-llm/commit/d758b96), [verdeelde berekening](https://github.com/hydra-mesh/distributed-llm/commit/d6bca76), [benchmark](https://github.com/hydra-mesh/distributed-llm/commit/dc592a3), [zelfstandige module](https://github.com/hydra-mesh/distributed-llm/commit/810aef6) en [optimalisatie](https://github.com/hydra-mesh/distributed-llm/commit/917c2de).
