# Modelonderdelen delen via WebRTC

Twee Chromium-processen draaien op één Linux-machine in aparte, tijdelijke browserprofielen. Alleen de zender krijgt het lokale [Qwen3.6 35B UD-Q4_K_M-bestand](../moe/weights.json). De testapplicatie regelt de verbinding met peer-network en een lokale signaleringsserver, zonder externe ICE-servers of internetdownloads. De ontvanger vraagt elk blok op met een offset en lengte van elk vier bytes. De zender begrenst de leesrechten tot één deelnemer en één bestandsbereik.

De ontvanger schrijft elk blok naar een tijdelijk bestand in OPFS. Na controle van de grootte en de SHA-256 van het hele onderdeel krijgt het bestand de definitieve naam. De proef leest het gepubliceerde bestand opnieuw en controleert de hash nogmaals. Beide controles verwerken een stroom van bytes met `@noble/hashes`. De verwachte hash komt van de testapplicatie en is onafhankelijk van de peer.

## Herhalen

Gebruik Node 24, de geïnstalleerde projectafhankelijkheden en Playwright Chromium. Voer de opdrachten uit vanaf de projectmap. `MODEL` verwijst standaard naar `../models/moe.gguf`. De proef controleert de totale bestandsgrootte en de inhoud van het geselecteerde bereik.

```sh
node lab/sharing/run.mjs
FULL_PART=1 node lab/sharing/run.mjs
```

- [Foutinjectie](result.json). De proef behandelt één echte down-projectie van expert 42 in laag 35 als zelfstandig testbestand van 720.896 bytes. De ontvanger verandert opzettelijk één bit bij de eerste overdracht. De controle weigert publicatie en verwijdert het tijdelijke bestand. Een nieuwe, expliciete poging slaagt. De ontvanger levert bovendien exact dezelfde bytes als de lokale referentie. Beide pogingen samen vereisten dertig verzoeken. De test gebruikt hier rechtstreeks `executeTransfers`.
- [Volledig onderdeel](full.json). De proef geeft `planSession` het Q4-profiel en een gesimuleerde beginsituatie. De zender biedt als opslagtoestel alleen onderdeel 1 aan. De ontvanger heeft volgens de inventaris de overige veertig delen, 30 GB netto RAM en precies 528.311.040 bytes vrije opslag. De aanvraag voor 131.072 posities dient alleen om de planning te testen. `deviceAssignment` levert één vereiste kopie op zonder internet. De ontvanger voert die via `prepareDevice` uit. Het gaat om de volledige eerste transformerlaag uit het [Q4-manifest](../moe/parts-q4.json), verdeeld over 4.161 verzoeken van maximaal 126.976 bytes.

De bestandslezingen, peer-overdracht en OPFS-controles zijn echt. De proef meet geen wifi tussen laptops, opslag na het sluiten van het browserprofiel of uitvoering van het model. De overige veertig onderdelen bestaan uitsluitend in de gesimuleerde inventaris van de ontvanger. `transferMs` omvat het opvragen van de blokken, het schrijven, de eerste integriteitscontrole en de publicatie. Het openen van de ruimte, de tweede controle en een eventuele mislukte poging vallen erbuiten.
