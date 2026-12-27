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

## Resultaten

De [eerste run](https://github.com/hydra-mesh/distributed-llm/actions/runs/52027566232) gebruikt het vastgelegde script van [245ec7b](https://github.com/hydra-mesh/distributed-llm/commit/245ec7b). De Qwen2.5-controle is lokaal uitgevoerd. Zie [alle antwoorden en timings](results/). JA en NEE zijn het aantal juiste beslissingen op respectievelijk vijf positieve en vijf negatieve fragmenten. De volgende twee kolommen tellen teruggevonden feiten op twaalf. Daarna volgen het aantal notities met extra ongefundeerde inhoud, het aantal bruikbare teksten en hoeveel daarvan daadwerkelijk zouden verschijnen. Deze drie kolommen betreffen alleen de vijf positieve fragmenten.

| Model Q4_K_M | JA | NEE | Feiten | Na JA | Ongefundeerd | Bruikbaar | Getoond en bruikbaar | Beslissing mediaan | Notitie mediaan |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Qwen2.5 0.5B | 0 | 4 | 4 | 0 | 2 | 1 | 0 | 2,39 s | 5,09 s |
| Qwen3.5 4B | 1 | 5 | 8 | 2 | 3 | 2 | 1 | 25,90 s | 40,24 s |
| Qwen3.5 9B | 1 | 5 | 12 | 2 | 2 | 3 | 0 | 40,55 s | 61,92 s |
| Ministral 3B | 0 | 5 | 3 | 0 | 3 | 0 | 0 | 95,98 s | 115,47 s |
| Granite 4.2 8B | 0 | 5 | 9 | 0 | 2 | 0 | 0 | 50,82 s | 87,13 s |

**De selectievraag is zelf een probleem.** Met Qwen3.5 9B bevatte de gevraagde tekst alle twaalf feiten. Toch zou bijna niets in de notities terechtkomen. Alleen bij Ors gaf het model JA. Juist daar vulde het een havenplaats in uit de geschiedenis. De nieuwe scène noemt geen plaatsnaam. De andere ongefundeerde bewering is gevoelig voor interpretatie. Als “Tunnel afgezegd (Thyr)” alleen verwijst naar de oorspronkelijke bedenker en geen toeschrijving van het afzeggen is, stijgt het aantal bruikbare teksten naar vier. De score na de selectievraag verandert daardoor niet.

**De limiet van tachtig tokens beïnvloedt de vergelijking.** Alle vijf notities van Granite en alle vijf van Ministral 3B raakten die grens. Granite kopieert vaak eerst het fragment. Zo kan een onbruikbare tekst toch veel feiten bevatten. Een langer antwoord of modelgerichte instructies kunnen de uitkomst veranderen. De vorige [proef met andere prompts en scènes](../paired-scores.md) gaf zes correcte beslissingen voor 4B na aanpassing aan die scènes. Dat resultaat bleek onvoldoende basis voor deze nieuwe proef.

[Granite](https://huggingface.co/ibm-granite/granite-4.2-8b), [Ministral 3B](https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512) en [Ministral 8B](https://huggingface.co/mistralai/Ministral-3-8B-Instruct-2512) noemen Nederlands expliciet. De [Qwen3.5-kaart](https://huggingface.co/Qwen/Qwen3.5-9B) noemt een brede meertalige dekking. Lees de [catalogus](../catalog/README.md) voor de bredere selectie. Taalondersteuning zegt weinig over de gevoeligheid voor Vlaamse uitdrukkingen, herroepen feiten en sprekersrollen.

## Variant met één verzoek per fragment

Na inzage in de eerste 4B-resultaten is [een tweede opdracht](https://github.com/hydra-mesh/distributed-llm/commit/6f77007) toegevoegd. Dezelfde tien fragmenten krijgen elk één verzoek met maximaal tachtig tokens. De tekst moet direct de notitie opleveren of alleen NEE. Elk ander niet-leeg antwoord wordt gezien als een poging tot een notitie. Dit is een bewuste simulatie van een eenvoudige toepassing. Een los JA of een omslachtige weigering kan geen bruikbare notitie opleveren. De vijf negatieve fragmenten worden alleen geteld als terecht overgeslagen of foutief weergegeven. Deze variant wijzigt ook de instructie en de labels. Het effect van het aantal verzoeken op zich kan hiermee niet worden geïsoleerd.

Herhaal met `node lab/dutch/run.mjs 4b --download --direct > /tmp/direct.jsonl` of via de workflow met `direct=true`. Zie de afzonderlijke runs met [4B](https://github.com/hydra-mesh/distributed-llm/actions/runs/52029068489) en [9B](https://github.com/hydra-mesh/distributed-llm/actions/runs/52029322135). De lokale Qwen2.5-controle dient uitsluitend als functionele test.

| Model | Tekst bij positief / 5 | Stil bij negatief / 5 | Feiten / 12 | Bruikbaar / 5 | Mediaan per fragment |
|---|---:|---:|---:|---:|---:|
| Qwen2.5 0.5B | 5 | 0 | 8 | 0 | 4,80 s |
| Qwen3.5 4B | 5 | 0 | 9 | 1 | 37,96 s |
| Qwen3.5 9B | 5 | 1 | 12 | 3 | 44,32 s |

Qwen3.5 4B noteerde onder meer dat “Amai” koffie vroeg, alsof dat een personage was. Het maakte van een bewusteloze oger een neergeschoten oger en zette de groep ten onrechte in een tunnel. Een hogere opbrengst aan feiten kan samengaan met meer ongewenste of onjuiste tekst.

Het 9B-model behandelde “Amai” ook als personage. Bovendien schreef het een uitspraak over een spelregel aan de DM toe die nooit is gedaan. Bij de vijf fragmenten waar wél een notitie nodig was, verwerkte het alle twaalf feiten. Toch bleven de herroepen sleuteloverdracht en de verkeerde havenlocatie staan. Het zou de andere drie notities nu wel tonen. Het aantal bruikbare notities alléén is dus een riskant criterium.

## Kosten van de modelinstructies

Bij dezelfde gebruikersvraag verwerkte Qwen3.5 per verzoek 98 tot 126 tokens, Ministral 3B 624 tot 656. De modellen hebben elk hun eigen tokenizer en chatsjabloon. Het [sjabloon van Ministral](https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512/blob/main/chat_template.jinja) voegt standaard gedetailleerde instructies toe over onder meer datum, tools en webtoegang. Controleer bij herhaling ook op datumafhankelijke verschillen. Het harnas biedt het model geen tools of internettoegang aan. De scheduler heeft baat bij de gemeten lengte van de volledige invoer en de herbruikbare prefix.

## Ministral 8B met hergebruik

In een [afzonderlijke run](https://github.com/hydra-mesh/distributed-llm/actions/runs/52030312337) is `--reuse` toegevoegd aan de oorspronkelijke taak, met dezelfde vragen en volgorde. Via de workflow is dat `reuse=true`. Zie [de gegevens](results/m8-reuse.jsonl). Na de eerste vraag kon de runtime 534 tot 600 invoertokens per verzoek hergebruiken bij een totale invoer van 624 tot 656 tokens. De eerste beslissing vergde 174,94 s. De mediane beslissing inclusief de eerste vergde 28,87 s en de mediane notitie 71,84 s. Dit verkent het gedeelde sjabloon van onafhankelijke fragmenten. Het is geen bewijs voor een groeiende sessie.

Het model leverde één terechte JA en vier terechte NEE-antwoorden. De vijf opgevraagde teksten bevatten samen zeven van twaalf feiten. Twee daarvan bleven na de beslissing over. Alle vijf teksten bereikten de grens van tachtig tokens en bleven onaf. Twee bevatten ongefundeerde toevoegingen. De sleutelcorrectie lukte inhoudelijk, maar de locatie van de haven werd opnieuw ingevuld uit de oude wiki.

**Eerste run PARTIAL.** Zonder hergebruik liep de [8B-taak](https://github.com/hydra-mesh/distributed-llm/actions/runs/52027566232/job/160866020686) tegen de toenmalige grens van 45 minuten. De hele workflow toont daarom `cancelled`. De vier overige taken slaagden. Het [deelbestand](partial/m8.jsonl) bevat veertien antwoorden. Alleen de laatste beslissing over de onbevestigde theorie ontbreekt. Het telt niet mee in bovenstaande totaalscores. De workflowreserve is voor volgende runs verhoogd tot honderd minuten per taak.

Bij de veertien gemeenschappelijke vragen kwamen alle negen beslissingen en drie van de vijf notities woordelijk overeen. De teksten over de ruil en het bergpad verschilden. Verschillende uitvoeringen met dezelfde CPU-aanduiding en modelhash garanderen dus geen identieke antwoorden. De oorzaak is niet geïsoleerd. De negen beslissingen duurden zonder hergebruik mediaan 163,02 s en met hergebruik 28,65 s. Voor de vijf notities was dit respectievelijk 201,28 en 71,84 s. Beide runners meldden Xeon 6975P-C. Dit zijn afzonderlijke momentopnamen, geen gecontroleerde snelheidstest op één vaste host.

## Advies voor Hydra

Bepaal samen met Nederlandstalige spelers welke weglatingen en toevoegingen zij accepteren. Beoordeel vervolgens nieuwe fragmenten zonder de modelnamen te tonen. Controleer specifiek of de notitie aansluit bij de **laatste** correctie, de bron van plaatsnamen en de rolverdeling. Laat de gebruiker de uitkomst bevestigen voordat die onderdeel wordt van de campagnegeschiedenis. Geen van deze korte proeven kwalificeert autonome live-notities.
