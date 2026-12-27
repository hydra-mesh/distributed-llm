# Welk model past bij de D&D-tafel?

[Schijfproef met 35B](lab/moe/) · [Nederlandse scènes](lab/dutch/) · [Modelonderzoek en bronnen](lab/catalog/) · [Publieke interface](src/advisor/) · [Werkelijke modelwissel](lab/switch/)

**Vervolg zonder WebRTC.** De [publieke runtime](src/runtime/README.md#dynamische-verdeling-van-gerouteerde-experts) kan nu ook met twee eigenaars expertwerk per positie laten verschuiven. De [gelijktijdige spraakproef](lab/routing36/) draait met lokaal geheugentransport. Afzonderlijke controles dekken [de volledige synthetische KV-cache](lab/kv36/), [acht experts in vier quantisaties](lab/quant36/) en [WebGPU via SwiftShader](lab/gpu36/). Oudere WebRTC-metingen zijn gebonden aan de toen gepinde ontwikkelversie van peer-network.

**Drie deelnemers en herstel.** De [vervolgproef](lab/fleet/) verdeelt 40 lagen over drie Chromium-processen, hergebruikt de toestand van 41 posities en schakelt na uitval via een nieuw plan terug naar lokale uitvoering. De [publieke API](src/runtime/README.md) ondersteunt een contextlimiet van 131.072 posities. Het experiment verwerkt korte invoer. De grens van 512 posities in de oudere laboratoriumproeven geldt voor die specifieke runs.

**Gecombineerde proef.** De [publieke keten](lab/chain/) doorliep planning, verzending van twee Q4-lagen naar een lege browser, verificatie, generatie, herstart en een tweede generatie zonder nieuwe modeloverdracht. Beide Nederlandse antwoorden kwamen exact overeen met llama.cpp. De tweede notitie vergde 477,72 s generatie. Beide Chromium-processen draaiden op dezelfde machine.

**Vervolgkeuze.** Hydra gebruikt Qwen3.6-35B-A3B als vaste onderzoeksfamilie. De [hybride browserproef](lab/moe/README.md#hybride-uitvoering-met-wisselende-budgetten) verplaatst de expertberekening van enkele lagen tijdens een generatie. De toepassing levert opslag, transport en toestemming per plan. De [scheduler kan alle opties opvragen](src/advisor/README.md#host-controlled-scheduling) en beslist over reserveringen. De technische benchmark hoort hier. Hydra beoordeelt de inhoud van de notities.

**Eerder advies uit de modelvergelijking.** Gebruik Qwen3.6-35B-A3B UD-Q4_K_M als grote proefkandidaat en Qwen3.5-9B Q4_K_M als kleinere vergelijking. Neem ook Gemma 4 26B-A4B IT op in de volgende fysieke vergelijking. Laat een mens beslissen wat in de gedeelde notities verschijnt. De hele keten van microfoon tot betrouwbare live notitie op meerdere laptops is nog niet gekwalificeerd.

## Past 35B in een omgeving met 16 GiB?

**Ja, met lezen vanaf schijf.** De [browserproef](lab/moe/README.md) doorliep alle 40 lagen van het 22,13 GB grote model. Hij laadde alleen de gebruikte expertmatrices en hield daarvan maximaal 1 GiB in de applicatiecache. Eén browser gebruikte in de telproef op zijn piek circa 3,8 GiB PSS. Linux hield daarnaast bestandspagina’s in het resterende RAM en kon deze verdringen. De native controle gebruikte een geheugenmapping van hetzelfde bestand. Een RAM-disk zou hiervoor extra werkgeheugen vragen.

Dezelfde zes token-ID’s kwamen uit llama.cpp, één browser, twee browsers met elk twintig lagen en twee browsers met elk de helft van de routeerbare experts. De tweede expertbrowser deed 2716 van de 5120 geselecteerde berekeningen. De router en gedeelde experts bleven op de eerste browser. Dit was echte uitvoering met WebRTC en twee processen op **één** host. Voor alle varianten bleef het bestand op dezelfde fysieke schijf staan. Die specifieke browserproef heeft een limiet van 512 posities, voert steeds één positie uit en is alleen bedoeld voor de vaste proef.

De keuze tussen beide verdelingen raakt vooral het netwerk. In de telproef hadden de expertbrowsers 638 retouren en 27,49 MB aan berichten nodig tegen 16 retouren en 0,26 MB bij volledige lagen. Bij bijna iedere laag was minstens één externe expert nodig. Voor laptops zou ik dus eerst hele lagen per eigenaar plaatsen en binnen elke eigenaar experts cachen. Vergelijk bij de fysieke proef ook een hybride variant die alleen bij geheugennood een deel van de experts extern plaatst.

Een [volledige Nederlandse opdracht](lab/moe/README.md#volledige-nederlandse-opdracht-via-webrtc) liep ook door twee browsers met elk twintig lagen. De 14 uitvoertokens kwamen exact overeen met de onafhankelijke referentie. Het resultaat was “Ors geeft zich over aan de stadswacht in de haven.” De oude vlucht naar de Slikbaai kwam terecht niet in de nieuwe notitie. De 138 invoertokens en 14 uitvoertokens vergden samen 231 s. Dit illustreert waarom een functionele schijfproef onvoldoende is voor livegebruik.

Een aparte [native test](lab/moe/results/allocation.jsonl) reserveerde met hetzelfde 35B-bestand via mmap 131.072 posities. De twee korte controles gaven dezelfde antwoorden als bij 512 posities. Uitsluitend dit reserveren en kort genereren zijn bewezen. De gewone browserbibliotheek, de experimentele browserroute en de native referentie hebben verschillende grenzen.

## Kiezen bij groeiende context

1. **Meet de groep.** Gebruik de [profiler](https://github.com/hydra-mesh/device-profiler) en expliciete toestemming voor een netto budget per apparaat. Reserveer ruimte voor OS, browser, audio, Whisper, gelijktijdige bestandsoverdrachten en het opruimen van oude workers. Tel geïntegreerd GPU-geheugen één keer. Gebruik logische cores en WebGPU-limieten alleen als bovengrenzen.
2. **Tel per model.** Tokeniseer het actuele transcript, wiki, menselijke notities, instructies en antwoordruimte in het eigen chatsjabloon. Geef ook de verwachte groei tot het volgende veilige wisselmoment mee. Een kleiner profiel mag vroeg in de sessie nuttig zijn. Plan een bewezen vervolgroute naar 131.072 posities voordat het profiel volloopt.
3. **Vergelijk volledige configuraties.** De grootte van het modelbestand bepaalt de kwaliteit en snelheid niet. Rangschik bruikbare opties op gemeten Nederlandse kwaliteit, notitietijd en aantal benodigde apparaten. Controleer apart of de invoerverwerking de doorlopende transcriptie bijhoudt. Ontbrekende metingen zijn een reden om de optie alleen in een proef te tonen.
4. **Voorspel de wissel.** Bij wllama kan de gereserveerde KV-capaciteit al bij aanvang worden toegewezen. Een vol lopende cache betekent dan geen geleidelijke RAM-stijging, maar wel een aanstaande nieuwe allocatie. Bij een groter venster kan een lagere gewichtsquantisatie van hetzelfde model voldoende zijn. Lagere KV-precisie verandert de aandachtstoestand en vereist aparte kwalificatie.
5. **Wissel op een notitiegrens.** Stop oude publicatie, geef workers vrij, controleer de vrije ruimte opnieuw, open de nieuwe configuratie en speel de gezaghebbende tekst uit RAM opnieuw af. Bereken met de nieuwe tokenizer. Neem de KV-cache van een andere quantisatie niet zomaar over. Als geen gemeten optie past, pauzeer AI en laat transcriptie en handmatige notities doorgaan. Bescherm door spelers bewerkte of verwijderde tekst via documentoperaties.

### Een rekenvoorbeeld

Drie laptops krijgen 16, 12 en 10 decimale GB toegekend, met daarnaast binnen elk budget 2 GB reserve. Neem volledige residentie, FP16-KV en de [synthetische kosten](src/advisor/scenarios.mjs). Qwen3.6 UD-Q6_K past bij 98.304 posities met 17/13/10 lagen. Bij 131.072 posities kosten alleen de gewichten en toestand samen al 32,06 GB tegenover 32 GB netto. UD-Q5_K_M past dan rekenkundig met 18/14/8 lagen. Bij verlies van het eerste apparaat blijft in diezelfde simulatie maximaal UD-Q2_K_XL over. Voor zulke lage precisies ontbreekt een kwaliteitsbewijs. Een kleiner goedgekeurd model kan beter uitpakken.

De [catalogus](lab/catalog/README.md) bevat 28 gecontroleerde GGUF-koppen. De schatter kan er 25 doorrekenen. De andere drie vereisen aparte logica voor lokale attentionvensters, hybride toestand of een extra voorspellingslaag. De zeven 35B-quantisaties zijn elk afzonderlijk onderzocht op bestandsgrootte en laagindeling. De oorspronkelijke proef voerde alleen UD-Q4_K_M volledig uit. De [seriële proef](lab/serial36/) vergelijkt alle zeven volledige modellen. Het geheugenverschil tussen 8K en 128K is bij deze familie circa 2,52 GB per sequentie. Bij Ministral 3 8B is hetzelfde verschil circa 17,11 GB.

### Integratie

Installeer een gecontroleerde Git-revisie met Node 24 en npm. De catalogus is optioneel en het importeren van de module downloadt geen gewichten.

```js
import models from '@hydra-mesh/distributed-llm/models.json' with { type: 'json' }
import { estimateProfile, planProfileRanges } from '@hydra-mesh/distributed-llm/advisor'

const model = models.find(m => m.id === 'Qwen3.6-35B-A3B-UD-Q4_K_M')
const resident = estimateProfile(model, 131072)
const onDemand = estimateProfile(model, 131072, 1024 ** 3)
const devices = [16, 12, 10].map((gb, i) => ({
  id: String(i), budget: gb * 1e9, reserve: 2e9,
  msPerLayer: i + 1, boundaryMs: 4,
}))
const scenario = planProfileRanges(model, 131072, devices)
console.log(resident.bytes, onDemand.bytes, scenario.owners)
```

[advisorDevice en adviseProfiles](src/advisor/README.md) verbinden deze berekeningen met echte capaciteiten, maximale wachttijd en gemeten modelprofielen. De toepassing levert een stabiele ID per combinatie van model, quantisatie, context, backend en eigenaars. Het antwoord bevat alle afwijzingsgronden en een actie `start`, `keep`, `switch` of `pause`. De [scheduler](https://github.com/hydra-mesh/workload-scheduler) beheert de reservering voor de hele groep. Een hypothetische MoE-plaatsing blijft een scenario. Het lab is geen algemene uitvoerder van de 25 profielen.

In de [werkelijke wisselproef](lab/switch/) met een gesimuleerde budgetdaling van 9 naar 5 GB sloot Chromium de actieve 9B-sessie, opende 4B en gaf na 14,15 s de juiste gecorrigeerde naam. Een budget van 2 GB leidde tot pauzeren. De andere proef reserveerde met 4B daadwerkelijk 131.072 posities en 4 GiB KV. Er werden 47 invoertokens gebruikt. Bij 128K **gevulde** invoer blijven vertraging, herstel en betrouwbaarheid onbewezen.

## Welke instellingen leveren de beste Nederlandse notities?

De tests gebruiken [tien verzonnen scènes](lab/dutch/cases.mjs), waaronder een Vlaamse opmerking, een Engels-Nederlandse confrontatie, wiki-informatie en ingetrokken uitspraken. Vijf bevatten nieuwe feiten. Vijf zouden geen notitie mogen opleveren. De twaalf verwachte feiten stonden vóór de beoordeling vast. Een complete notitie moet alle verwachte feiten uit die scène bevatten, namen respecteren, in begrijpelijk Nederlands staan en geen ongefundeerde toevoeging doen. Volledig bruikbaar is dus een strengere maat dan een juiste beslissing.

De [browserreeks](lab/dutch/) gebruikt wllama. Voor de [35B-reeks](lab/moe/) is de native CPU-referentie gebruikt, met dezelfde gebruikersvragen, grenzen en scoringscode. De engines, sjablonen en hardware verschillen. De tweede instructie is gemaakt na de eerste resultaten. Dit is verkennend onderzoek op dezelfde voorbeelden en de beoordeling is door AI uitgevoerd. Er zijn geen opnamen, echte campagnes of menselijke evaluaties gebruikt.

| Model | Opdracht | Juiste notitiekeuze / 5 | Terecht stil / 5 | Feiten die doorkomen / 12 | Volledige notities die doorkomen / 5 |
|---|---|---:|---:|---:|---:|
| Qwen3.6 35B-A3B Q4 | Direct notitie of NEE | 5 | 5 | 10 | 3 |
| Qwen3.5 9B Q4 | Direct notitie of NEE | 5 | 1 | 12 | 3 |
| Qwen3.5 4B Q4 | Direct notitie of NEE | 5 | 0 | 9 | 1 |
| Qwen3.6 35B-A3B Q4 | Aparte JA/NEE-vraag | 2 | 5 | 3 | 1 |
| Qwen3.5 9B Q4 | Aparte JA/NEE-vraag | 1 | 5 | 2 | 0 |
| Qwen3.5 4B Q4 | Aparte JA/NEE-vraag | 1 | 5 | 2 | 1 |
| Ministral 3 8B Q4 met prefixhergebruik | Aparte JA/NEE-vraag | 1 | 4 | 2 | 0 |
| Ministral 3 3B Q4 | Aparte JA/NEE-vraag | 0 | 5 | 0 | 0 |
| Granite 4.2 8B Q4 | Aparte JA/NEE-vraag | 0 | 5 | 0 | 0 |

**Waarom 35B verder testen?** Bij de directe instructie schreef het model terecht niets over koffie, spelregels, een terugblik, een duplicaat en een vermoeden. Het noemde de gecorrigeerde ontvanger en het juiste metaal van de sleutel, maar liet Vaël als gever weg. Bij de overnachting ontbrak de gesloten poort. De kleinere 9B-versie vermeldde alle twaalf feiten, maar behield ook achterhaalde informatie en reageerde op vier van de vijf negatieve fragmenten. De totaalscore voor volledige teksten alleen zou dit verschil verhullen.

**Waarom de snelheid nog openstaat.** Op de machine met te weinig RAM kostte een directe 35B-notitie vanaf schijf 33 tot 82 s. Dat maakt deze opstelling geschikt om werking te controleren. Voor het product telt ook hoeveel nieuwe spraak ondertussen is binnengekomen. Noteer afzonderlijk de leeftijd van het oudste onverwerkte fragment, de vertraging tot de zichtbare notitie en het herstel na het verlaten van een apparaat. De mediaan van alle verzoeken inclusief korte NEE-antwoorden onderschat de tijd voor een echte notitie.

## Volgende fysieke vergelijking

* Vergelijk één snelle laptop met twee en drie echte laptops op wifi en bekabeld, met 35B Q4, 9B Q4 en een afzonderlijk gekwalificeerd Gemma 4 26B-A4B-profiel. Houd de vraag en uitvoerlimiet gelijk. Meet koude start, warme herhaling, echte SSD-lezingen, cachetreffers en netwerkretouren. Neem CPU en fysieke WebGPU afzonderlijk op.
* Laat één model bij voorkeur met een stabiele prefix beslissen en formuleren. Controleer het effect van het bijwerken van notities op cachehergebruik. Gebruik nieuwe, blind beoordeelde Nederlandse scènes met bronverwijzingen, Vlaamse tussenzinnen, namen, correcties en gebeurtenissen uit een vorige sessie. Wissel het model alleen als de verwachte winst opweegt tegen het herlezen.
* Bouw werkelijk op tot 131.072 posities inclusief uitvoerruimte, met vier tot vijf uur audio en transcriptie. Verlies een apparaat tijdens de wissel. Meet of een openstaande notitie precies eenmaal verschijnt en de oude transcriptie behouden blijft. Een tekort aan betrouwbare opties moet zichtbaar zijn. Behoud menselijke correcties en zorg dat de tafel kan blijven doorspelen.

## Reproduceerbaarheid

[35B-code en browserproef](https://github.com/hydra-mesh/distributed-llm/commit/7c036ee) · [Nederlandse 35B-proef en 128K-reservering](https://github.com/hydra-mesh/distributed-llm/commit/82d6750) · [Adviseur](https://github.com/hydra-mesh/distributed-llm/commit/06809e2) · [Catalogus](https://github.com/hydra-mesh/distributed-llm/commit/ee0d62c) · [Openbare exports](https://github.com/hydra-mesh/distributed-llm/commit/8c3e3d2)

[Modelwissel en 128K-allocatie](https://github.com/hydra-mesh/distributed-llm/actions/runs/52028362604) en de [browsermatrix](https://github.com/hydra-mesh/distributed-llm/actions/runs/52030285427) slaagden. Bij de [eerste taalreeks](https://github.com/hydra-mesh/distributed-llm/actions/runs/52027566232) slaagden vier van de vijf taken. Ministral 8B haalde zonder hergebruik 14 van 15 antwoorden binnen 45 minuten. [Met prefixhergebruik](https://github.com/hydra-mesh/distributed-llm/actions/runs/52030312337) werden alle vijftien verwerkt. De afzonderlijke directe opdrachten voor [4B](https://github.com/hydra-mesh/distributed-llm/actions/runs/52029068489) en [9B](https://github.com/hydra-mesh/distributed-llm/actions/runs/52029322135) slaagden technisch. Een [eerdere matrix](https://github.com/hydra-mesh/distributed-llm/actions/runs/52028360444) verliep tijdens het downloaden van Ubuntu-pakketten voor Playwright. Geen van deze workflows test fysieke laptops. De 35B-proeven zijn lokaal in de Linux-VM uitgevoerd.

## Bij aanvang van de sessie

De [planner en runtime](src/runtime/README.md) hebben elk een eigen ingang in hetzelfde pakket. In het [rekenvoorbeeld](examples/session.mjs) hebben drie laptops 13, 9 en 7 GB netto RAM en 2, 11 en 8 GB vrije opslag. Alleen A heeft de volledige Q4. Bij 131.072 gereserveerde posities kiest de testapplicatie de eerste mogelijkheid zonder internetgebruik. De planner verdeelt 20, 15 en 5 lagen. B en C vragen samen 10,64 GB aan A. Indien gewenst kan nog 7,90 GB tussen deelnemers worden gekopieerd. Dan zijn 35 van de 41 onderdelen dubbel aanwezig. Zes hebben dus nog steeds maar één eigenaar. Met onveranderde budgetten en bewaarde bestanden vraagt de volgende sessie geen verplichte overdracht.

Dit is een simulatie. Afzonderlijk slaagden de [kopie van één complete laag naar OPFS](lab/sharing/) en de [generatie vanuit twee gescheiden gewichtsdelen](lab/moe/README.md#alleen-de-eigen-gewichten-per-worker). De volledige keten op fysieke laptops is nog niet beproefd.
