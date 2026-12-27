# Nederlandse tekst via de publieke Qwen3.6-keten

**Reikwijdte van WebRTC-metingen.** De WebRTC-proeven hier horen bij [peer-network f882dd3](https://github.com/hydra-mesh/peer-network/tree/f882dd3231aa9a0e4a4f491e0120bf4062e5c30e). De bibliotheek verandert snel. Hercontroleer berichtlimieten, time-outs, vertrekdetectie en doorvoer bij iedere nieuwe versie. De metingen op één machine voorspellen geen prestaties op een fysiek netwerk.

[Node-planner en test](run.mjs) · [Browserapplicatie](index.html) · [Runtime](../../src/runtime/qwen36.ts) · [Tokenizer](../../src/runtime/tokenizer.ts)

## Opzet

De test bouwt met Vite een productieversie van een toepassing. De toepassing importeert de publieke pakketexports voor planning, transport, voorbereiding, tokenisatie en generatie. De browser ontvangt alleen de tekst van de opdracht en een vaste grens van 32 uitvoertokens. De verwachte tokenreeksen en antwoorden blijven in de Node-test. De browser gebruikt geen native inferentieservice.

- De Linux-VM heeft één schijf, vier CPU-equivalenten en een RAM-limiet van 16 GiB. De twee Chromium-processen draaien in aparte tijdelijke profielen. Het netwerk is WebRTC op dezelfde machine met een lokale signaleringsserver. Browseraanvragen buiten loopback zijn geblokkeerd.
- A opent het lokaal geverifieerde Qwen3.6-35B-A3B UD-Q4_K_M-bestand van 22.134.528.992 bytes. Alleen A krijgt het bestand via de bestandskiezer. B begint met lege OPFS-opslag. Een eerste poging met een vluchtig profiel stopte wegens onvoldoende opslagquotum bij de tweede laag. Gebruik een schijfgebonden profiel met voldoende vrije ruimte. De test ruimt zijn eigen tijdelijke profielen na afloop op.
- De planner vergelijkt Q5, Q4 en Q3 bij een internetlimiet van nul. Q4 is de enige beschikbare variant. De synthetische netto RAM-budgetten van 21,2 en 2 GB en de vrije opslag van 0 en 2 GB dwingen een ongelijke verdeling met twee benodigde deelnemers af. Dit zijn scenariowaarden. In de VM leest de worker op aanvraag vanaf schijf met een LRU van 384 MiB per browser.
- A verzorgt de gedeelde gegevens en de eerste 38 lagen. B ontvangt onderdelen 39 en 40 via het geïnjecteerde transport. De host laat alleen de geplande bestandsbereiken en deelnemer toe. Elke tijdelijke OPFS-kopie wordt na een volledige SHA-256-controle gepubliceerd. De toepassing sluit daarna de bestandendienst. B leest de opgeslagen bestanden opnieuw en controleert ze tegen het meegeleverde manifest voordat de workers starten.
- Beide rekenworkers krijgen uitsluitend hun toegewezen Blobs. A stuurt per positie één activatie naar B. B berekent zijn beide lagen met eigen toestand en geeft één vector terug. A selecteert greedy het volgende token. De aanvraag en het antwoord bevatten een sessiekenmerk, de laaggrens, de contextlimiet en de positie. De sessie stopt bij een fout. Begin na een fout op beide toestellen met nieuwe workers en een nieuw sessiekenmerk.
- Na het eerste antwoord sluit de test beide browsers volledig af. Hij start nieuwe browserprocessen met dezelfde profieldirectories op dezelfde origin, opent een nieuwe verbinding en leest de inventaris opnieuw uit OPFS. De tweede opdracht gebruikt de bewaarde lagen. De KV-cache wordt niet hergebruikt.

## Herhalen

Gebruik Node 24, Python 3, Chromium met Playwright en de [gepinde Q4](../moe/weights.json). De test downloadt geen gewichten. Voer vanaf de hoofdmap uit.

```sh
npm ci
npx playwright install --with-deps chromium
npm run build:lib
MODEL=../models/moe.gguf node lab/chain/run.mjs > /tmp/chain.jsonl
QWEN36_MODEL=../models/moe.gguf node --test tests/qwen36-tokenizer.test.mjs
```

De uitvoer bevat uitsluitend vooraf vastgelegde synthetische scènes. De controle vergelijkt invoer en uitvoer token voor token met de [native correctie](../moe/results/reference.jsonl) en de [native wiki-opdracht](../moe/results/direct.jsonl). De runtime telt de generatie van het afsluitende im_end-token mee als rekenstap en laat het weg uit de teruggegeven teksttokens. De test controleert voor beide deelnemers de aantallen stappen, laagberekeningen, expertberekeningen en toegewezen bytes.

`elapsedMs` bij generatie start in de worker vóór de eerste invoerpositie. `totalMs` begint bij planning, nadat de browserverbinding bestaat. Het omvat eventuele overdracht, opnieuw openen en controleren, initialisatie, generatie en het ophalen van tellers. Het controleren van het oorspronkelijke GGUF-bestand in Node, starten van Chromium en opzetten van de verbinding vallen erbuiten. De opdrachten verschillen. Vergelijk hun totale tijden dus niet als snelheidsmeting van opslaghergebruik.

## Gemeten resultaten

[Meetregels en token-ID's](results.jsonl) · [Publieke API](../../src/runtime/README.md#qwen36-met-twee-deelnemers) · [Git-revisie van de runtime](https://github.com/hydra-mesh/distributed-llm/commit/eec0f98dc90a4d8f9aab73d008dbad0ee1437270)

| Meetpunt | Lege ontvanger | Na herstart van beide browsers |
|---|---:|---:|
| Opdracht | Gecorrigeerde ontvanger | Nieuwe D&D-notitie |
| Modelbytes van internet | 0 | 0 |
| Modelbytes via WebRTC | 1.120.586.496 | 0 |
| Verzoeken voor modelonderdelen | 8.826 | 0 |
| Ophalen, schrijven en eerste controle | 66,26 s | Geen overdracht |
| Invoer / tekstuitvoer | 39 / 2 | 138 / 14 |
| Activatieretouren inclusief afsluitend token | 41 | 152 |
| Tijd tot eerste token | 126,37 s | 430,56 s |
| Generatie inclusief promptverwerking | 132,63 s | 477,72 s |
| Totaal vanaf planning | 209,79 s | 485,63 s |
| Vergelijking met llama.cpp | PASS | PASS |

A kreeg 21.013.942.496 bytes en B kreeg 1.120.586.496 bytes. Beide generaties eindigden uit zichzelf vóór de grens van 32 tokens. De eerste uitvoer was “Daan”. De tweede was “Ors geeft zich over aan de stadswacht in de haven.” De oude vlucht richting Slikbaai verscheen niet in de nieuwe notitie. B voerde bij de tweede opdracht 304 laagberekeningen en 2.432 expertberekeningen uit. De teller `remoteCount` betreft alleen afzonderlijke expertverzoeken. Bij deze laagverdeling is die nul. De tellers `requests` van beide deelnemers beschrijven dezelfde retouren.

De gelijke cachelimiet van 384 MiB per browser bleek ongunstig bij deze asymmetrische verdeling. A vroeg in de tweede proef 87,99 GB aan expertmatrices op en had geen enkele treffer in de applicatiecache. B vermeed 4,60 GB aan leesverzoeken via de cache. De bestandscache van het besturingssysteem kan een deel van de overige verzoeken opvangen. Dit zijn dus geen metingen van fysieke SSD-lezingen. Een aparte installatietest liep tijdens een deel van de tweede generatie. Behandel de tijden als waarnemingen van functionele proeven.

De proef is uitgevoerd in Chromium 161 op één Linux-host. Een echte wifi-verbinding tussen laptops, een gevuld contextvenster van 128K, live transcriptie, andere quantisaties, GPU-inferentie en herverdeling tijdens een lopende generatie zijn in deze keten niet getest. De browser-OPFS-ruimte is eindig. Controleer lokale quota en schijfruimte voordat het plan wordt geaccepteerd. Bij een quota- of integriteitsfout moet de host de actuele inventaris opnieuw opvragen.

De [vervolgproef met drie browsers](../fleet/) gebruikt dezelfde testapplicatie met een aangepaste expertcache. De cijfers hierboven horen bij de oorspronkelijke run met twee browsers.
