# Volledige KV-cache voor Qwen3.6-35B-A3B

Deze proef vult de [werkelijke paginacache](../../src/runtime/qwen/decoder.mjs) met synthetische sleutels en waarden. Alle tien lagen met volledige attention blijven gelijktijdig in het geheugen. Voor elke laag berekent de test de laatste positie over 131.072 posities voor alle zestien heads. De proef controleert ook dat elke laag een extra positie afwijst.

## Herhalen

Gebruik Node 24 en een 64-bits systeem met ruim 5 GiB vrij geheugen plus procesruimte. Draai de twee opdrachten afzonderlijk vanuit de hoofdmap. Voor de tweede opdracht zijn Playwright en Chromium nodig. Alle modules komen uit de lokale broncode.

```sh
node lab/kv36/run.mjs
node lab/kv36/browser.mjs
```

[De gedeelde test](check.mjs) controleert de laagindeling tegen de vaste Q4-tensorlayout en de benodigde ruimte tegen `qwen36Memory`. Per positie per laag zijn er twee groepen, telkens met 256 sleutelelementen en 256 waarde-elementen in FP32. Dat geeft 4.096 bytes per positie per laag, samen 5.368.709.120 bytes of 5 GiB. De gedeelde FP64-scorebuffer van 1 MiB is al aanwezig bij de eerste geheugenmeting.

## Onafhankelijke controle

De sleutels zijn rijen van een Walsh-matrix. Elk blok van 256 posities bevat elke rij eenmaal. De query is een van die rijen gedeeld door vier. Na de schaalfactor van de decoder is de score bij een overeenkomst 4 en anders 0. De test controleert na de exponentiële omzetting alle 20.971.520 scores. De referentie gebruikt rechtstreeks de noemer `512 × (exp(4) + 255)` en telt per positie één niet-nulle bijdrage per groep op. De eerste en de laatste positie krijgen opvallende waarden met tegengesteld teken.

De 40.960 uitvoercomponenten moeten exact gelijk zijn aan de onafhankelijke som met FP32-afronding na elke stap. Daarnaast vergelijkt de test met een FP64-som. In de eerste controle viel bij bijna opheffende termen de relatieve afwijking ten opzichte van de eindsom buiten 0,000002. Om rekening te houden met die opheffing gebruikt de aanvullende controle als schaal de som van de absolute bijdragen, met ondergrens 1. De limiet blijft 0,000002. De exacte FP32-controle geldt voor iedere component.

Dit is een geheugentest en een numerieke controle van het attentiongedeelte op de laatste positie. De proef laadt geen modelgewichten, berekent geen prompt van 131.072 tokens en toetst geen gesprekskwaliteit, netwerk of snelheid van volledige inferentie. De tijden in de logboeken omvatten de onafhankelijke controle.

## Resultaten op Linux x64

| Omgeving | Laatste positie | Hoogste geschaalde afwijking tegenover FP64 |
|---|---|---:|
| [Node 24.22.3](results.json) | PASS voor 160 heads | 0,000001895 |
| [Chromium 161.0.8219.4 in een moduleworker](browser.json) | PASS voor 160 heads | 0,000001895 |

Node rapporteerde 5.368.709.084 bytes extra ArrayBuffers bij het vullen. Het verschil van 36 bytes met de berekende omvang past binnen de meetmarge van 1 MiB voor andere buffers die het proces aanmaakt of vrijgeeft. Het resident geheugen van het hele Node-proces bedroeg na de controles 5.480.108.032 bytes. Het browserlogboek laat deze velden leeg omdat de gebruikte Node-tellers daar ontbreken.
