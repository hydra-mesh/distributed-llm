# Modelkeuze voor Nederlandstalige sessies

**Vergelijk Qwen3.6-35B-A3B UD-Q4_K_M met Qwen3.5-9B Q4_K_M, Ministral 3 8B en Gemma 4 26B-A4B.** De eerste twee hebben relatief weinig KV-geheugen nodig. Ministral vermeldt expliciet Nederlands en scoort goed op Nederlands tekstbegrip. Gemma combineert een kleiner MoE-bestand met onafhankelijke Nederlandse meetresultaten. De praktijktest moet bepalen of de kwaliteit bij dezelfde vertraging en geheugenruimte voldoende is.

[25 berekenbare profielen](models.json) · [3 afwijkende architecturen](research.json) · [Nederlandse browserproef](../dutch/) · [Oorspronkelijke eisen](https://github.com/sander-van-damme/hydra/blob/e9ed44318f97b095a4352b535125d9e78afc4cf7/docs/research/LLM.md)

**Bewijsgrens.** PASS voor het ophalen en ontleden van 28 echte GGUF-koppen met HTTP Range, de bestandsidentiteiten volgens Hugging Face en de hieronder beschreven berekeningen. De catalogus geeft geen van deze modellen automatisch vrij. Ondersteuning van de architectuur, de precieze quantisatie, Nederlandse kwaliteit, ingestelde én gevulde context, snelheid, opslag en eventuele verdeling moeten afzonderlijk blijken uit echte uitvoering. Alle combinaties zonder afzonderlijke meting blijven UNTESTED. Alleen tekstgewichten zijn opgenomen.

## Wat past er als het gesprek groeit?

De tabel geeft **decimale GB** voor één sequentie. Bestandsgrootte is een benadering voor resident geladen gewichten inclusief GGUF-kop. Tel hierbij FP16-KV voor de aangegeven **gereserveerde** capaciteit en de geschatte vaste recurrente toestand. Een runtime kan de hele cache al bij het openen reserveren. Houd rekening met tussenbuffers, extra kopieën, allocatieafronding, WebGPU, Whisper, de browser en het besturingssysteem. Meet per apparaat. Een som over de hele groep bewijst geen uitvoerbare plaatsing.

| Model en bestand | Bestand | KV KiB/token | 8.192 | 32.768 | 131.072 |
|---|---:|---:|---:|---:|---:|
| Qwen3.6 35B-A3B UD-IQ2_M | 11,52 | 20 | 11,76 | 12,26 | 14,27 |
| UD-Q2_K_XL | 12,29 | 20 | 12,52 | 13,03 | 15,04 |
| UD-Q3_K_M | 16,60 | 20 | 16,83 | 17,34 | 19,35 |
| UD-Q4_K_M | 22,13 | 20 | 22,37 | 22,87 | 24,88 |
| UD-Q5_K_M | 26,46 | 20 | 26,69 | 27,19 | 29,21 |
| UD-Q6_K | 29,31 | 20 | 29,54 | 30,05 | 32,06 |
| Q8_0 | 36,90 | 20 | 37,14 | 37,64 | 39,65 |
| Qwen3.5 35B-A3B Q4_K_M | 22,02 | 20 | 22,25 | 22,75 | 24,77 |
| Qwen3 30B-A3B Instruct 2507 Q4_K_M | 18,56 | 96 | 19,36 | 21,78 | 31,44 |
| Qwen3.5 9B Q8_0 | 9,53 | 32 | 9,85 | 10,65 | 13,88 |
| Qwen3.5 9B Q4_K_M | 5,68 | 32 | 6,00 | 6,81 | 10,03 |
| Qwen3.5 4B Q4_K_M | 2,74 | 32 | 3,06 | 3,87 | 7,09 |
| Ministral 3 14B Instruct Q4_K_M | 8,24 | 160 | 9,58 | 13,61 | 29,71 |
| Ministral 3 8B Instruct Q4_K_M | 5,20 | 136 | 6,34 | 9,76 | 23,45 |
| Ministral 3 3B Instruct Q4_K_M | 2,15 | 104 | 3,02 | 5,64 | 16,11 |
| Granite 4.2 8B Q4_K_M | 5,35 | 160 | 6,69 | 10,72 | 26,82 |
| Granite 4.2 3B Q4_K_M | 2,24 | 80 | 2,92 | 4,93 | 12,98 |
| Phi-4 mini instruct Q4_K_M | 2,49 | 128 | 3,57 | 6,79 | 19,67 |
| EuroMoE 2.6B-A0.6B Instruct 2512 Q4_K_M | 1,62 | 24 | 1,82 | 2,42 | — |

**Een keuze kan onderweg omslaan.** Ministral 3 3B is bij 8K iets kleiner dan Qwen3.5 4B. Bij 128K vraagt het naar schatting ruim tweemaal zoveel. Granite 4.2 8B vraagt bij 128K zelfs meer dan Qwen3.6 35B Q4. Bij een netto gewichten- en toestandsbudget van 28 GB kan Qwen3.6 UD-Q5_K_M bij 32K theoretisch passen en bij 128K te groot worden. UD-Q4_K_M blijft dan een kandidaat. Als 128K al bij de start wordt gereserveerd, geldt de rechterkolom direct.

Gebruik voor vroege sessies ook kortere modellen wanneer een langere, geteste vervolgrichting beschikbaar is. Laat het model ieder transcript met zijn eigen tokenizer tellen, inclusief chatsjabloon, wiki, instructies en antwoordruimte. Meet tijd en tijdelijk dubbel geheugen bij overstappen. Behandel een andere quantisatie als een nieuwe sessie met heropbouw vanuit de gezaghebbende tekst in RAM. Een gelijk chatsjabloon garandeert geen uitwisselbare KV. Wissel bij voorkeur op een notitiegrens, met voldoende marge voor het verwerken van de achterstand.

## MoE met weinig RAM

De [modelconfiguratie](https://huggingface.co/Qwen/Qwen3.6-35B-A3B/blob/345d467b117d1fd5eda9b879a5988de9ae5f47a7/config.json) en de [zeven varianten](https://huggingface.co/unsloth/Qwen3.6-35B-A3B-GGUF/tree/a483e9e6cbd595906af30beda3187c2663a1118c) geven verschillende antwoorden op twee vragen. De configuratie bepaalt welke experts per laag kunnen meedoen. De GGUF-tensortabel vertelt hoe groot ze echt zijn.

* Per laag kiest de router 8 van 256 experts. De gedeelde expert blijft beschikbaar. Bij UD-Q4_K_M zijn **19.568.525.312 van 22.134.528.992 bytes** gewichten van gerouteerde experts. De drie GGML-typen in die tensors zijn 12, 13 en 14, respectievelijk Q4_K, Q5_K en Q6_K. Controleer ondersteuning per type. Eén generieke Q4-decoder volstaat hier niet.
* Bij volledig selectief lezen resteert 2,566 GB voor het overige bestand. Inclusief 128K-KV en recurrente toestand wordt dat **5,316 GB vóór expertcache, actieve experts en overige buffers**. Bij nul cachetreffers en even grote experts binnen elke tensor gaat het om circa 612 MB opgevraagde expertgewichten per nieuw token over alle 40 lagen. De feitelijke schijfbelasting hangt af van cachetreffers en leesgranulariteit. Tijdens het verwerken van meerdere invoertokens kunnen de selecties overlappen.
* Gebruik echte schijfopslag voor alleen de gewichten. Een RAM-disk verbruikt juist RAM. Meet bij een schijfproef ook de bestandscache van het besturingssysteem, leesvolume, wachttijd en actieve pieken. Controleer lokaal en verdeeld dezelfde tokens en routerkeuzes. Bij verdeling over laptops is het logisch om experts bij hun laag uit te voeren en afzonderlijk de kosten van routering binnen één laag te meten.
* Een UD-Q3- of IQ2-bestand heeft andere typen en een andere foutverdeling. Gebruik de Nederlandse proef op elke variant afzonderlijk voordat die een alternatief bij geheugendruk mag zijn.

## Wat is bekend over Nederlands?

De officiële kaarten van [Ministral 3](https://huggingface.co/mistralai/Ministral-3-8B-Instruct-2512/tree/d2ff65a33fc5f72d77a65a2bc366feefd44ca320), [IBM Granite 4.2](https://huggingface.co/ibm-granite/granite-4.2-8b/tree/a7042144125ce5ae64f89610e8289647fc000b9a), [Phi-4 mini](https://huggingface.co/microsoft/Phi-4-mini-instruct/tree/cfbefacb99257ffa30c83adab238a50856ac3083) en [EuroMoE](https://huggingface.co/utter-project/EuroMoE-2.6B-A0.6B-Instruct-2512/tree/96e19829c2fe57c4d5d484ecbd6b0ad6b950cac6) noemen Nederlands expliciet. EuroMoE past als vroege MoE-proef met 64 experts en een limiet van 32.768 tokens. Voor 128K valt die variant af. De modelkaart van Qwen3.5 beschrijft 201 talen en dialecten. Voor **Qwen3.6-35B-A3B** vond ik in de onderstaande bron geen afzonderlijke Nederlandse score.

De [Nederlandse EuroEval-tabel](https://github.com/EuroEval/leaderboards/blob/1a77f1d2f8ba1ba05ab73287fb090d76bf41b2e0/leaderboards/dutch_all.csv) bevat onafhankelijke aanwijzingen. Hier staan uitsluitend validatieregels met een gerapporteerde context van 8192 en de eerste maat per taak. [Maten](https://github.com/EuroEval/EuroEval/blob/efdfe9b7398e1960bb529b7f2c562a32d029b5de/src/frontend/generated/task-metrics.json) zijn micro-F1 zonder MISC op CoNLL-NL, F1 op SQuAD-NL en ChrF3++ op WikiLingua-NL. De brontabel bevat ook onzekerheidsmarges, tweede maten en versienummers.

| Model uit EuroEval | Entiteiten | Tekstbegrip | Samenvatten |
|---|---:|---:|---:|
| Gemma 4 31B IT | 80,20 | 78,78 | 34,07 |
| Qwen3.5 35B-A3B **FP8** | 79,32 | 77,19 | 33,59 |
| Gemma 4 26B-A4B IT | 73,64 | 76,63 | 33,98 |
| Ministral 3 14B Instruct 2512 | 61,20 | 79,71 | 34,62 |
| Gemma 4 E4B IT | 62,12 | 75,98 | 33,75 |
| Ministral 3 8B Instruct 2512 | 67,52 | 76,08 | 32,97 |
| Qwen3.5 9B | 62,86 | 47,70 | 32,62 |
| Qwen3.5 4B | 56,46 | 41,41 | 31,16 |

Dit zijn externe aanwijzingen voor de selectie van proefmodellen. De instellingen voor redeneren verschillen. EuroEval meet hier geen gedistribueerde GGUF-uitvoering, lange sessies of het herkennen van een correctie door de spelleider. Overlap met een referentiesamenvatting kan ook hoog zijn als één cruciale naam onjuist is. Gebruik de Nederlandse D&D-proef voor de keuze en controleer daarna herkenning van personen, inventaris, tijdsvolgorde en eerdere besluiten bij toenemende afstand in het transcript.

## Drie kandidaten buiten de automatische berekening

De [onderzoeksprofielen](research.json) hebben geverifieerde bestandsindelingen. Hun toestandsmodel vraagt afzonderlijke validatie.

1. [Gemma 4 26B-A4B IT](https://huggingface.co/google/gemma-4-26B-A4B-it/tree/4d7ae4984b7db7de8f8457170b3f1a419ee76d52) is de interessantste extra MoE-proef. UD-Q4_K_M is 16,95 GB, waarvan 14,35 GB gerouteerde gewichten. De router kiest 8 uit 128. De 30 lagen hebben 5 globale attentionlagen en 25 lokale met een venster van 1024. Controleer lokale KV-reservering, gedeelde sleutels en waarden en de gecombineerde expertmatrices. Het model specificeert 262.144 posities.
2. [NVIDIA Nemotron 3 Nano 30B-A3B](https://huggingface.co/nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B-BF16/tree/bf77c3174f68ad409e1c2aa60daeb46e32d1c606) combineert Mamba, attention en MoE met 6 uit 128 experts. Q4_K_M is 24,57 GB. De modelkaart vermeldt Nederlands trainingsmateriaal en EuroEval bevat Nederlandse resultaten. De lijst officieel ondersteunde talen laat Nederlands weg. De GGUF-kop geeft 1.048.576 posities tegenover 262.144 in de vastgelegde bronconfiguratie. Gebruik de lagere grens voor een eerste onderzoek en controleer de NVIDIA-licentie.
3. [Qwen3.8 27B](https://huggingface.co/Qwen/Qwen3.8-27B/tree/37561816e66b5b9153b1b64c10968c18c1e6f4a0) heeft een UD-Q4_K_M van 16,56 GB. De bron beschrijft 64 lagen en één extra voorspellingslaag. De GGUF-kop telt 65 blokken. Blok 64 bevat daadwerkelijk `nextn`-tensors. Eerst vaststellen hoe de runtime dit blok behandelt.

## Reproductie

Voer vanaf de projectmap de volgende opdrachten uit met Python 3.10+ en curl. De offline tests gebruiken uitsluitend vastgelegde bestanden.

```sh
python3 lab/catalog/test_catalog.py
python3 lab/catalog/verify.py Qwen3.6-35B-A3B-UD-Q4_K_M
python3 lab/catalog/verify.py --all
```

De tweede opdracht leest de eerste 16 MiB van één GGUF. De laatste leest 448 MiB over 28 bestanden, plus kleine JSON-antwoorden. De controle gebruikt vastgezette revisies, vergelijkt de LFS-grootte en SHA-256 met de metadata, eist een overeenkomende HTTP Content-Range en berekent de hashes van de GGUF-kop en het chatsjabloon opnieuw. De **volledige** SHA-256 komt bij deze proef van de aanbieder. Verifieer het hele bestand bij installatie. Dit script is uitsluitend bedoeld voor de geselecteerde vertrouwde, ongesplitste GGUF-bestanden.

* `modelRevision` identificeert de onderzochte upstreamconfiguratie. De exacte trainings- of conversiebron van een derde partij kan hiervan afwijken. `revision` en `files` identificeren de gebruikte GGUF. Controleer licenties vóór verspreiding. De GGUF-kaarten noemen Apache-2.0, behalve MIT voor Phi en eigen voorwaarden voor NVIDIA.
* `sharedBytes` omvat de kop en alle tensors buiten de lagen. `blockBytes` telt uitgelijnde bestandsbereiken per laag. `routedExpertBytes` is daar een deel van en telt uitsluitend `_exps.weight`. Het omvat geen router, gedeelde experts of afzonderlijke schalen.
* `kvBytesPerToken` is voor alle volledige attentionlagen samen. Bereken voor FP16 twee arrays maal twee bytes maal het aantal volledige lagen, KV-koppen en kopdimensie. Voor Qwen3.6 zijn dat 20.480 bytes per token. Voor elk ander blok in deze Qwen-hybriden reserveert de schatting 2.195.456 bytes voor FP32-toestand van de lineaire attention en de convolutie. Controleer die aanname bij iedere runtime.
* `contextTokens` komt van de upstreamconfiguratie en `ggufContextTokens` uit de GGUF-kop. Het veld zegt niets over de feitelijke capaciteit van de gekozen browser. Gebruik dezelfde meetcriteria voor alle profielen en onderwerp elk aanbod aan de beschikbare RAM-, GPU-, tijds- en kwaliteitsbudgetten.
