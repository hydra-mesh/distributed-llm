# Zeven volledige Qwen3.6-35B-A3B-modellen

[Native proef](https://github.com/hydra-mesh/distributed-llm/actions/runs/52150616500) · [Native herhaling en Chromium](https://github.com/hydra-mesh/distributed-llm/actions/runs/52155905494) · [Meetgegevens](results.jsonl) · [Manifesten](parts.json)

De [workflow](../../.github/workflows/serial36.yml) test één variant tegelijk op een tijdelijke Ubuntu-runner. De [launcher](run.py) controleert vooraf de vrije ruimte, downloadt één GGUF in blokken van 32 MiB en controleert de volledige SHA-256. Na de generatie verwijdert hij de tijdelijke map, ook bij een gewone Python-exceptie. Bij een harde onderbreking verdwijnt de tijdelijke runner. Voor de grootste variant vereist de launcher 36,90 GB plus 512 MiB reserve, buiten de software-installatie. De zeven bestanden samen zouden circa 155 GB innemen.

## Geheugen en opslag

De tabel toont de geschatte blijvende tensoren per worker in GiB, berekend met `qwen36Memory(131072, start, end, 384 * 2 ** 20, quant)`. A heeft de gedeelde gegevens en lagen 0–19. B heeft lagen 20–39. De browser leest gerouteerde experts van schijf. De twee expertcaches zijn elk begrensd op 384 MiB. Dit zijn planningswaarden voor FP32, exclusief onder meer tokenizer, tijdelijke buffers, paginacache, browser en Whisper. De generatieproef gebruikte 512 posities.

| Variant | Bestand in GB | A in GiB | B in GiB |
| --- | ---: | ---: | ---: |
| UD-IQ2_M | 11,52 | 4,03 | 3,42 |
| UD-Q2_K_XL | 12,29 | 4,03 | 3,42 |
| UD-Q3_K_M | 16,60 | 4,44 | 3,65 |
| UD-Q4_K_M | 22,13 | 4,55 | 3,65 |
| UD-Q5_K_M | 26,46 | 4,67 | 3,65 |
| UD-Q6_K | 29,31 | 4,67 | 3,65 |
| Q8_0 | 36,90 | 4,66 | 3,65 |

Bij deze verdeling scheelt Q4 naar IQ2 ongeveer 10,61 GB opslag en 0,75 GiB blijvende tensoren. Een lager aantal bits verkleint vooral de gerouteerde gewichten op schijf. Geef de planner de werkelijke budgetten per apparaat en alleen de toegelaten varianten in voorkeursvolgorde. Controleer bij een tekort ook de laagverdeling, cachegrootte en contextreservering. Wisselen vereist een nieuwe sessie en het opnieuw verwerken van de benodigde context.

## Controle

Alle zeven varianten leverden in beide native runs en in Chromium dezelfde antwoorden. De veertien browseruitvoeren kwamen token voor token overeen met de referentie. Bij alle zeven kreeg Daan de sleutel. In beide reeksen bevestigde de launcher de verwijdering van elk tijdelijk model.

Beide native proeven gebruiken node-llama-cpp 3.22.5 met geheugenmapping. In de tweede proef controleert [layouts.py](layouts.py) de tensorindeling en tokenizer. De [browserproef](index.html) gebruikt de publieke planner, tokenizer en twee workers via memoryNetwork op dezelfde machine. De workers zien afzonderlijke slices uit één bestand. Alle onderdelen staan al in de inventaris. Dit meet geen bestandsoverdracht of peer-network.

De korte opdrachten controleren het vervolg van “1, 2, 3, 4,” en de Nederlandse correctie “Noor krijgt de sleutel. Correctie: Daan krijgt hem.” De controle vergelijkt invoer en gegenereerde token-ID's met de native referentie voor dezelfde variant. Ze controleert ook de laag- en experttellers en het cachemaximum. Twee korte, synthetische opdrachten zijn onvoldoende om notitiekwaliteit, lange context of realtimeprestaties op laptops te beoordelen.

Importeer de manifesten via `@hydra-mesh/distributed-llm/parts.json` en kies de sleutel met de exacte variantnaam. Elk manifest bevat de SHA-256 van het model en offsets, lengtes en SHA-256-waarden voor de gedeelde gegevens en veertig lagen. De bestaande export `parts-q4.json` blijft bruikbaar.

## Herhalen

Kies in GitHub Actions **Qwen3.6 serial GGUF qualification**. Kies voor de eerste run alle varianten met browser uit en voor de tweede alle varianten met browser aan. Bewaar de uitgepakte JSONL-bestanden per run in een aparte map. Gebruik dezelfde runtime en catalogus als de tweede run.

```sh
node lab/serial36/collect.mjs native-directory browser-directory nieuw-resultaat
python3 lab/serial36/test_run.py
node --test tests/qwen36-evidence.test.mjs
```

De collector schrijft alleen nieuwe bestanden en controleert beide runs tegen elkaar en tegen de huidige WASM-kern. De laatste test controleert de in deze repository opgeslagen resultaten zonder modellen te downloaden.
