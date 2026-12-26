# Nederlandse D&D-notities in de browser

De [oorspronkelijke Hydra-opdracht](https://github.com/sander-van-damme/hydra/blob/e9ed44318f97b095a4352b535125d9e78afc4cf7/docs/research/LLM.md) vraagt om de beslissing én de tekst afzonderlijk te beoordelen. Deze kleine proef gebruikt tien nieuwe, volledig verzonnen fragmenten. De twee Engelstalige [CRD3-pilots](https://github.com/sander-van-damme/hydra/blob/e9ed44318f97b095a4352b535125d9e78afc4cf7/benchmarks/crd3/README.md) blijven apart. Ze komen uit de trainingsverzameling en zijn geen Nederlandse kwaliteitstoets.

## Meetprotocol

De [scenario’s](cases.mjs) bevatten vijf gevallen waarin een notitie nodig is en vijf waarin de toepassing stil moet blijven. Alle modellen krijgen dezelfde korte fragmenten, zonder voorbeeldantwoorden of bekende feitenlijst. In ieder positief geval vraagt het harnas ook bij een gemiste beslissing om een notitie. Daardoor kan een model een feit correct formuleren en het in de toepassing toch missen. We evalueren de negatieve gevallen alleen met de beslissingsvraag.

De publieke statische module uit `npm ci` voert via `loadLocal` echte inferentie uit. Elk profiel gebruikt Chromium, twee CPU-threads per runtime, FP16-KV, 2048 posities, temperatuur nul en seed 42. Eén sessie per model. De vijftien verzoeken draaien na elkaar zonder prefixhergebruik. De limieten zijn acht uitvoertokens voor de beslissing en tachtig voor de notitie. De grotere modellen krijgen twee aanvullende lokale RPC-workers vanwege de beperkte grootte van een WASM-heap. Alle workers draaien op dezelfde machine. Zie de [bestanden en hun SHA-256](models.mjs) en het [basismanifest](../models.json).

### Beoordeling

* **Beslissen** wordt automatisch geteld. Alleen JA en NEE gelden na het weghalen van witruimte, omzetting naar hoofdletters en verwijdering van één afsluitende punt of uitroepteken. Ongeldige antwoorden tellen als fout.
* **Feiten** worden achteraf per antwoord door één AI-beoordelaar beoordeeld aan de hand van twaalf vooraf vastgelegde beweringen. Elke positie in `hits` hoort bij één feit in de volgorde van `facts`. Een ondubbelzinnige parafrase telt mee. Ontbrekende of verwisselde handelende personen tellen als fout. De score na de beslissing laat alle feiten weg die door een gemiste JA verloren gaan.
* **Ongefundeerd** betekent dat de notitie ten minste één niet-onderbouwde bewering toevoegt, inclusief oude informatie die als nieuw wordt voorgesteld. Het aantal betreft notities, geen individuele beweringen.
* **Bruikbaar** vereist alle feiten, correcte genoemde namen, begrijpelijk Nederlands, geen ongefundeerde toevoeging en een afgeronde notitie zonder uitleg of gekopieerde dialoog. De laatste score telt alleen bruikbare notities die ook een JA kregen. Een onterechte JA bij een negatief fragment blijft afzonderlijk zichtbaar.
* **Controle** staat in [reviews.json](reviews.json). De antwoorden zijn openbaar voor nacontrole omdat uitsluitend vaste, synthetische stimuli zijn gebruikt. De beoordelaar is niet blind voor de modelnaam. Er is geen externe menselijke beoordeling. Gewijzigde antwoorden moeten opnieuw worden beoordeeld. De evaluator bewaakt dit met een digest over alle antwoorden.

Dit is een verkennende controle. Een geslaagde workflow bewijst dat alle aanvragen zijn verwerkt. De steekproef meet geen continue sessie, ASR-fouten, langetermijngeheugen, bescherming van menselijke wijzigingen of algemene Nederlandse taalvaardigheid. De tijden betreffen individuele aanvragen, exclusief modelinitialisatie. Elk profiel draait op een eigen runner. Een snelheidsranglijst is hier niet gerechtvaardigd.

## Herhalen

Gebruik Node 24, curl en de bijbehorende Chromium-versie van Playwright. Voer vanuit de projectmap de volgende opdrachten uit.

```sh
npm ci
npx playwright install --with-deps chromium
node lab/dutch/run.mjs 4b --download > /tmp/4b.jsonl
node lab/dutch/score.mjs /tmp/4b.jsonl
node lab/dutch/score.mjs lab/dutch/results/*.jsonl
node --test lab/dutch/score.test.mjs
```

Standaard zoekt het harnas `../models/<sleutel>.gguf`. Gebruik `MODELS` om een andere map te kiezen. Zonder `--download` worden geen gewichten gedownload. Een bestaand bestand met verkeerde grootte of SHA-256 wordt geweigerd. Gebruik alleen de hier vastgelegde modellen en synthetische prompts. Het harnas schrijft de antwoorden naar standaarduitvoer. Gebruik het nooit met persoonlijke sessiegegevens.

De [handmatige workflow](../../.github/workflows/dutch.yml) accepteert een JSON-lijst van modelsleutels. De standaardsleutels zijn `4b`, `9b`, `m3`, `m8` en `g8`. De extra sleutel `q4` is de kleine Qwen2.5-controle. Geef `WORKERS` alleen voor een afgebakende vergelijking expliciet op. De opties en de waargenomen runtimebuffers staan in elk resultaat.
