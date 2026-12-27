# Qwen3.6-35B-A3B · gerouteerde experts in vier quantisaties

Deze [proef](run.py) controleert de rekencodes voor één gerouteerd deel van laag 20, geteld vanaf nul. De test gebruikt de echte gepakte modelgewichten op Hugging Face en een synthetische vector van 2.048 waarden. Hij gebruikt geen gesprekstekst, transportbibliotheek of scheduler.

## Wat de proef doet

1. Lees per variant de volledige GGUF-header via HTTPS uit de [gepinde catalogus](../catalog/models.json). Verifieer de header met SHA-256 en bepaal offsets, afmetingen en GGML-types van de relevante tensoren. Controleer per leesactie de HTTP-status 206, het exacte Content-Range en het aantal bytes.
2. Lees de FP32-router en bepaal de acht hoogst scorende experts uit 256. Haal alleen hun gate-, up- en down-matrices op. Controleer de selectie en de SHA-256 van het monster tegen de [opgeslagen metingen](results.jsonl). De hash bevat op volgorde van offset telkens de absolute offset als acht little-endian bytes en de bijbehorende gegevens. De digest van het volledige bestand kan met deelbereiken niet worden gecontroleerd.
3. Voer de [bestaande decoder en WASM-kern](project.mjs) uit onder Node met een expertcache van nul bytes. Controleer de acht expert-ID's en het aantal gelezen bytes. Bereken per expert de twee invoerprojecties, SiLU, vermenigvuldiging en uitvoerprojectie. Combineer de resultaten met de gewichten van de router.
4. Gebruik voor de onafhankelijke referentie de native GGML-functies `dequantize_row_*` voor FP32-gewichten en NumPy voor matrixproducten, SiLU en de gewogen som met FP64-accumulatie. De relatieve L2-fout moet voor elke expert en de gecombineerde vector kleiner zijn dan 0,00001. De noemer is de norm van de overeenkomstige referentie.

## Reproduceren

Op Linux x64 met Node 24, Python 3.12 en curl. Installeer de referentiebibliotheek in een aparte tijdelijke map. De test verwijdert tijdelijke modelonderdelen na iedere variant en schrijft de resultaten naar stdout.

```sh
deps=$(mktemp -d)
npm install --prefix "$deps" --ignore-scripts @node-llama-cpp/linux-x64@3.22.5
python3 -m venv "$deps/env"
"$deps/env/bin/python" -m pip install numpy==2.3.5
export GGML_BASE="$deps/node_modules/@node-llama-cpp/linux-x64/bins/linux-x64/libggml-base.so"
OPENBLAS_NUM_THREADS=1 "$deps/env/bin/python" lab/quant36/run.py > "$deps/replay.jsonl"
```

De gemeten SHA-256 van `libggml-base.so` was `77ac1bc3c41ec82c6ed58ed645be4d23dc8eaef04337efb7916ea71799f99e6f`. De WASM-kern had SHA-256 `1c4bf877166f88186180c025dab2f31f29dea82dca94128872c197c1b95ae342`.

## Meetresultaten

| Bestand | Gate / up / down | Router en 24 matrices in bytes | Grootste relatieve L2-fout per expert | Relatieve L2-fout gewogen som |
|---|---|---:|---:|---:|
| UD-Q4_K_M | Q4_K / Q4_K / Q5_K | 17.301.504 | 4,43 × 10⁻⁷ | 4,04 × 10⁻⁷ |
| UD-Q5_K_M | Q5_K / Q5_K / Q6_K | 20.512.768 | 4,23 × 10⁻⁷ | 3,73 × 10⁻⁷ |
| UD-Q6_K | Q6_K / Q6_K / Q6_K | 22.740.992 | 3,73 × 10⁻⁷ | 3,42 × 10⁻⁷ |
| Q8_0 | Q8_0 / Q8_0 / Q8_0 | 28.835.840 | 2,96 × 10⁻⁷ | 2,61 × 10⁻⁷ |

**PASS voor de geteste berekening.** De router selecteerde in alle vier bestanden dezelfde ID's in dezelfde volgorde (18, 217, 245, 243, 175, 187, 50, 4). Alle 32 expertuitvoeren en alle vier gewogen sommen bleven binnen de foutgrens. Inclusief vier headers las de proef 133.351.296 bytes uit de modelbestanden. De tijdelijke opslag bevat steeds hoogstens één variant. Een tweede uitvoering met dezelfde software en vooraf vastgelegde hashes leverde een byte voor byte identiek JSONL-bestand op.

**PARTIAL voor modelondersteuning.** De getallen meten de afwijking tussen twee implementaties op dezelfde gequantiseerde gewichten. Ze geven geen rangorde voor tekstkwaliteit of snelheid. De proef omvat één vaste invoer, één router en acht experts per bestand. De gedeelde expert, attention, andere lagen, tokenizer, geheugenverdeling en tekstgeneratie vallen erbuiten. De [publieke 35B-uitvoerder](../../src/runtime/README.md) blijft beperkt tot het eerder gekwalificeerde Q4-bestand. Voor IQ2, Q2 en Q3 ontbreken rekencodes voor een deel van de gebruikte GGML-typen.
