# Een goedgekeurd overdrachtsplan uitvoeren

Hydra reserveert eerst opslag, controleert de bevoegdheden van de deelnemers en kiest de toegestane bronnen. De bibliotheek opent zelf geen verbinding. Ze roept de meegegeven functies in de volgorde van het plan aan. Zo kan een laptop na een eerste download zelf als bron dienen.

```js
import { executeTransfers } from '@hydra-mesh/distributed-llm/runtime'

export async function prepare(transfers, adapters, signal, allowInternet = false) {
  return executeTransfers(transfers, {
    read(part, offset, length, signal) {
      if (part.from === null) {
        return adapters.download(part, offset, length, signal)
      }
      return adapters.readPeer(part, offset, length, signal)
    },
    stage(part, signal) {
      return adapters.openTemporaryPart(part, signal)
    },
  }, { signal, allowInternet, chunkBytes: 64 * 1024 })
}
```

De functies in `adapters` zijn voorbeelden van verantwoordelijkheden van de toepassing. Ze leggen geen API op aan file-storage of peer-network.

- Een opdracht bevat `{sha256, part, bytes, from, to}`. De SHA-256 in hexadecimale notatie met kleine letters identificeert de volledige GGUF. De host controleert ook het onderdeelnummer en de lengte tegenover zijn vertrouwde manifest. Controleer per bron en doel of delen is toegestaan. Een internetbron vereist zowel `from: null` als `allowInternet: true`. Bij peeruitval stopt de overdracht zonder stilzwijgend internetgebruik.
- `read` levert exact de gevraagde bytes als `Uint8Array`. De offset is relatief aan het logische onderdeel. Voor een onderdeel met verspreide bereiken vertaalt de host de aanvraag naar een of meer fysieke bestandslezingen in manifestvolgorde. Er is één aanvraag tegelijk, standaard 64 KiB en maximaal 1 MiB.
- `stage` opent tijdelijke opslag op `to`. Het resultaat implementeert [TransferStage](transfer.ts). Elke `write` rondt af voor de volgende lezing. `verify` moet de opgeslagen bytes controleren tegen onafhankelijk vertrouwde gegevens voor dat onderdeel, bijvoorbeeld een getekend manifest met deelhashes. Alleen de hash van de volledige GGUF volstaat daarvoor niet. Zonder geschikt bewijs weigert de host publicatie.
- Na succesvolle controle publiceert `commit` het onderdeel atomair. Alleen bij succes mag de ontvanger het als beschikbare bron melden. De host geeft annulering door aan alle lopende I/O. Als de commit al is uitgevoerd, meldt de adapter succes. `abort` verwijdert tijdelijke gegevens en moet na annulering nog kunnen draaien.
- Bij een fout blijven eerder gepubliceerde onderdelen bewaard. Werk de inventaris bij en vraag een nieuw plan aan. Als zowel de overdracht als het opruimen mislukt, bevat `AggregateError.errors` beide oorzaken.

De vijf [contracttests](../../tests/transfer.test.mjs) gebruiken tijdelijke opslag in het geheugen. Ze vereisen geen netwerkverbinding.
