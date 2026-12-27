# Dynamische expertverdeling tijdens spraakherkenning

[Publieke API](../../src/runtime/README.md#dynamische-verdeling-van-gerouteerde-experts) · [Browserproef](index.html) · [Launcher](run.mjs) · [Native referentie](../moe/results/reference.jsonl)

## Opstelling

De productiebuild van de testpagina opent twee Qwen3.6-35B-A3B UD-Q4_K_M-workers in één Chromium-procesgroep. De launcher controleert de volledige SHA-256 van het model van 22.134.528.992 bytes. Beide workers lezen uit dezelfde fysieke schijf via aparte Blobs. De helper heeft vooraf toegang tot twee extra lagen. De proef gebruikt `memoryNetwork` met binaire kopieën. Ze gebruikt geen WebRTC, peer-network, Hydra, externe scheduler of externe opslagdienst.

Elke worker beheert twintig lagen en een expertcache van maximaal 384 MiB. De netto testbudgetten bedragen 5 GB voor A en 4 GB voor B. De limiet van 131.072 posities vereist volgens de runtime respectievelijk 4.888.250.080 en 3.919.729.920 bytes aan gereserveerde tensorruimte inclusief cache. Een eerste poging met 4 GB voor A werd bij het openen terecht geweigerd. De korte Nederlandse opdracht vult 41 posities. De [aparte KV-proef](../kv36/) vult alle posities met synthetische waarden.

Bij de eerste, derde en volgende oneven opdrachten vraagt de coördinator vóór iedere positie hoeveel expertberekeningen de helper mag overnemen. Het vaste testpatroon is reproduceerbaar en reageert niet op meetgegevens.

| Posities vanaf nul | Extra lagen waarvan B de acht gekozen experts uitvoert |
|---|---|
| 0–3 | Geen |
| 4–15 | 18 en 19 |
| 16–27 | 19 |
| Vanaf 28 | Geen |

Per aangepaste opdracht moeten 36 extra retouren precies 288 expertberekeningen verschuiven van A naar B. De verdeling verandert zonder opnieuw te beginnen. Voor even opdrachten blijven de experts bij hun eigen lagen. Alle opdrachten lopen op dezelfde twee workers met een nieuwe sequentietoestand. De launcher controleert alle 13.120 expertberekeningen per opdracht via tellers en vergelijkt de tokens met de onafhankelijke llama.cpp-uitvoer van de Nederlandse correctie “Daan”.

Whisper Large V3 Turbo Q5_0 verwerkt een synthetische Engelse Flite-clip op de CPU met twee threads. Alleen de lengte van de transcriptie wordt opgeslagen. Deze belasting meet geen Nederlandstalige herkenningskwaliteit. Het kunstmatige gesprek gaat direct naar Qwen. De uitvoer van Whisper is geen invoer voor Qwen.

## Herhalen

Gebruik Node 24, Chromium en de [gepinde Q4-gewichten](../moe/weights.json). Plaats het bestand in `../models/moe.gguf` of stel `MODEL` in. Gebruik ffmpeg met Flite en een aparte map voor de spraakbestanden.

```sh
npm ci
npx playwright install --with-deps chromium
python3 lab/fetch.py whisper
npm install --prefix ../models @fugood/node-whisper-wasm@1.2.0-rc.3
ffmpeg -loglevel error -f lavfi -i "flite=text='The silver key is hidden in the castle. My friend will guard the bridge until dawn.':voice=slt" -ar 16000 -f f32le ../models/speech.pcm
node lab/routing36/run.mjs
SOAK_SECONDS=300 node lab/routing36/run.mjs
```

Standaard zijn er drie modelopdrachten en één transcriptie. `REPEAT` verandert het aantal opdrachten. Met `SOAK_SECONDS` start de launcher gedurende de gekozen tijd steeds een volgende generatie en verwerkt Whisper achtereenvolgens dezelfde clip. Beide taken ronden hun laatste opdracht af. Voor een afzonderlijke duurtest van vijf uur kan de host `SOAK_SECONDS=18000` gebruiken. De periodieke timer meet de grootste tussenruimte bij een doel van 20 ms. Op Linux telt de launcher om de vijf seconden de PSS van de gevonden browserprocessen op. Dat is een steekproef van gedeeld en privégeheugen van de hele proef. Het is geen exacte piekmeting van de twee workers.

## Eerste reeks

[Logboek](results.jsonl) op Linux met 16 GiB RAM, vier CPU-equivalenten en Chromium 161. Deze reeks liep vóór de toevoeging van de timer, de PSS-metingen en de lus voor spraakherkenning. Het laatste record bevat daarom één object voor de spraakproef. `remoteCount` telt cumulatief alle extra expertaanroepen sinds het openen. `routed` telt de verplaatste banken binnen één generatie.

| Opdracht | Extra expertberekeningen op B | Totaal A / B | Tijd tot eerste token | Hele generatie |
|---|---:|---:|---:|---:|
| 1 | 288 | 6.272 / 6.848 | 226,11 s | 234,67 s |
| 2 | 0 | 6.560 / 6.560 | 128,33 s | 137,04 s |
| 3 | 288 | 6.272 / 6.848 | 128,33 s | 134,96 s |

**PASS voor de functionele controle.** Alle antwoorden kwamen exact overeen met de twee referentietokens. Alle vier de fases van de verdeling werkten tijdens dezelfde opdracht. De extra onderdelen waren op voorhand beschikbaar. Bij het verschuiven van een bank werd geen bestand verzonden.

**FAIL voor realtime spraakherkenning in deze opstelling.** Een fragment van 4,45 s vergde 186,97 s en leverde 83 tekens op. Die verwerking overlapte de eerste opdracht. De installatiecontrole liep ook tijdens een deel van de eerste opdracht en de volgende proef startte tijdens de derde opdracht. De tijden isoleren geen effect van expertroutering op snelheid.

## Herhaalde belasting

[Logboek bij SOAK_SECONDS=300](soak.jsonl). De twee Qwen-workers werkten 316,58 s en rondden drie generaties af in respectievelijk 126,71 s, 90,12 s en 99,72 s. Alle zes generaties over beide proeven leverden de referentietokens. De eerste generatie van de tweede proef overlapte de vorige proef gedeeltelijk.

Whisper verwerkte de clip drie keer in 136,65 s, 131,37 s en 157,25 s. De laatste transcriptie eindigde na het sluiten van de Qwen-workers. In totaal vergde 13,35 s audio 425,27 s, ongeveer 31,9 maal de audiolengte. Er was steeds maar één transcriptie tegelijk. Dit is geen meting van een live wachtrij.

De grootste gemeten tussenruimte op de 20 ms-timer was 244,54 ms over 15.640 tikken. De hoogste PSS-steekproef was 4.882.902 KiB (4,66 GiB) voor de gehele Chromium-procesgroep. Na het sluiten van de Qwen-workers daalde dat naar circa 1,69 GiB tijdens de laatste transcriptie. Een lekvrije sessie van meerdere uren, realtime Nederlands en fysieke laptops blijven onbewezen.
