# Een kleinere Qwen-sessie na een budgetwijziging

[Uitvoering 52028362604](https://github.com/hydra-mesh/distributed-llm/actions/runs/52028362604) op Ubuntu in Chromium 161. Werkelijke generatie met twee gecontroleerde GGUF-bestanden op dezelfde runner via de openbare bundel. De budgetwijziging en de gelijke kwaliteitsscores zijn synthetisch. Deze korte functionele proef kwalificeert geen laptop en geeft geen inhoudelijk oordeel over beide modellen.

## Testverloop

1. Kalibreer op de vaste invoer met Qwen3.5 4B Q4_K_M en Qwen3.5 9B Q4_K_M. Beide krijgen twee threads per runtime, FP16-KV en 2048 posities. Het 9B-model heeft twee extra lokale RPC-workers. Stel het actieve model in op 9B. De eerste invoer noemt Noor als ontvanger van een zilveren sleutel.
2. Bied de planner dezelfde opties aan bij 9, 5 en 2 GB. Dit zijn drie opgelegde limieten voor de LLM binnen een verder ongewijzigd systeem. De planner adviseert achtereenvolgens behouden, wisselen en pauzeren.
3. Sluit de 9B-sessie, open de geselecteerde 4B-sessie en verwerk het transcript met de correctie vanuit RAM. Controleer het resultaat tegen de referentie van het 4B-model, zodat we het effect van de overstap kunnen onderscheiden van een inhoudelijk verschil tussen modellen.

[Resultaat](switch.jsonl) **PASS**. De 9B-uitvoer noemde Noor. De 4B-uitvoer gaf alleen Daan en kwam overeen met de 4B-referentie. Er werden 54 prompttokens en nul cachetreffers gerapporteerd. De overgang kostte 14,15 s waarvan 5,30 s voor openen en 8,84 s voor verwerken en antwoorden. De bijna onmiddellijke terugkeer van dispose bewijst geen onmiddellijke fysieke terugwinning van RAM. De gemeten revisie 21d37e4 gaat vooraf aan [de toevoeging van RPC-ringen](https://github.com/hydra-mesh/distributed-llm/commit/7161920), die bij 9B nog 67.108.992 bytes meetellen. De drie beslissingen blijven bij deze grenzen gelijk.

## Contextreservering

[Afzonderlijke 4B-proef](allocation.jsonl) **PASS voor allocatie en korte generatie**. Chromium reserveerde met drie lokale extra workers 131.072 posities. De KV-buffers van 1024, 1536 en 1536 MiB tellen op tot 4 GiB. De recurrente toestand vergde circa 50,25 MiB. Initialiseren duurde 9,72 s. De eerste aanvraag gebruikte 47 invoertokens en leverde 30 tokens op. Een herhaling leverde identieke uitvoer. De ruimte voor nog eens ruim 130.000 tokens werd hier niet gevuld.

Gebruik [Model change and long allocation](../../.github/workflows/switch.yml) of draai na npm ci en Playwright-installatie `node lab/switch/run.mjs --download`. Dit haalt ongeveer 8,42 GB aan modellen op in de map naast de repository. De volledige lange-allocatieopdracht staat in dezelfde workflow. Voor een sessiewissel in Hydra zijn generatiebewaking, verificatie van vrij geheugen, transcriptie tijdens de wissel en opnieuw tellen met de nieuwe tokenizer nodig. Een budget op zichzelf zegt niets over de wachtrij tijdens het herlezen van uren transcript.
