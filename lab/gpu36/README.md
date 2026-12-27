# WebGPU-proef voor acht Qwen3.6-experts

**PASS voor de numerieke proef op SwiftShader. BLOCKED voor een fysieke GPU.** In Chromium 161 op deze Linux-host gaf de opstart zonder extra vlaggen `Missing requested WebGPU adapter`. De expliciet gekozen softwareadapter voerde de [WGSL-code](expert.wgsl) uit. De publieke 35B-runtime gebruikt nog CPU en WebAssembly.

## Afbakening

De [test](run.mjs) leest laag 0 en laag 39 van het [gepinde UD-Q4_K_M-model](../moe/weights.json). Voor elke laag wordt het volledige onderdeel tegen zijn [SHA-256](../moe/parts-q4.json) gecontroleerd. De twee lagen krijgen elk een zelfstandige synthetische invoervector op positie nul. De bestaande decoder berekent op de CPU de attention, normalisatie en keuze van acht experts. De browser ontvangt alleen de geselecteerde gepakte expertmatrices, de invoer na normalisatie en de referentie-uitvoer. Playwright onderschept alle verzoeken lokaal.

De eerste GPU-opdracht berekent voor acht experts de Q4_K-projecties van de gate en de up-matrix. De tweede combineert die met SiLU en berekent de down-projecties in Q5_K of Q6_K. Iedere werkgroep telt met 64 threads één rij op. De softwareadapter gebruikt dezelfde shader als de hardwareproef. De [CPU-referentie](../../src/runtime/qwen/decoder.mjs) gebruikt de bestaande WASM SIMD-kern en een andere optelvolgorde.

Per laag controleert de proef viermaal 8 × 2.048 uitvoerwaarden vóór de gewogen combinatie van de experts. De criteria zijn uitsluitend eindige waarden, maximale absolute fout onder 0,0001 en relatieve L2-fout onder 0,00001. De laatste maat is de norm van het verschil gedeeld door de norm van de referentie over alle vier herhalingen.

| Laag | Down | Gepakte bytes | Max. absolute fout | Relatieve L2-fout | Eerste opdracht | Mediaan bij hergebruik |
|---:|---|---:|---:|---:|---:|---:|
| 0 | Q5_K | 15.204.352 | 3,07 × 10⁻⁸ | 4,47 × 10⁻⁷ | 875,8 ms | 910,1 ms |
| 39 | Q6_K | 16.318.464 | 2,38 × 10⁻⁷ | 4,57 × 10⁻⁷ | 847,9 ms | 906,1 ms |

De [metingen](results.jsonl) lopen van het schrijven van de invoer tot het kopiëren van de uitvoer naar de CPU. De eerste opdracht schrijft ook de gewichten. De drie volgende herhalen dezelfde invoer met dezelfde buffers. Schijflezingen, routerberekening en shadercompilatie vallen buiten die tijden. De proef onderbouwt geen uitspraak over hardwareversnelling, wisselende experts, gegenereerde tokens of volledige GPU-inferentie.

## Herhalen

Gebruik Node 24, de afhankelijkheden uit `npm ci` en Chromium via Playwright. Voer vanuit de hoofdmap uit.

```sh
node lab/gpu36/check.mjs
MODEL=../models/moe.gguf node lab/gpu36/run.mjs
HARDWARE=1 MODEL=../models/moe.gguf node lab/gpu36/run.mjs
```

De eerste opdracht controleert de opgeslagen cijfers en shaderdigest zonder gewichten. De tweede gebruikt uitsluitend de softwareadapter in een tijdelijk testproces. De derde laat de extra browserflags weg en weigert een fallback-adapter. Controleer op een fysieke laptop ook de adapteridentiteit en het energieprofiel. Vergelijk bij een vervolgmeting met dezelfde invoer op CPU en neem de kosten van nieuwe expertgewichten bij iedere routerkeuze op.
