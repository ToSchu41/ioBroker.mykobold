# ioBroker.myKobold

Steuert einen Vorwerk Kobold VR200 über das MyKobold-Konto. Die Einmalcode-Anmeldung, Geräteerkennung und Befehle orientieren sich an der [Home-Assistant-Integration von bndtblds](https://github.com/bndtblds/homeassistant-vorwerk) und der [pybotvac-Protokollreferenz](https://github.com/stianaske/pybotvac). Der Adapter läuft in Node.js und verwendet die inoffizielle MyKobold-Cloud-Schnittstelle.

## Installation

Der GitHub-Repositoryname lautet `ioBroker.myKobold`. Der npm-Paketname ist `iobroker.mykobold`, die Adapter-ID in ioBroker lautet `mykobold`.

Voraussetzungen sind Node.js ab 20, ioBroker js-controller ab 6, Admin ab 7 und ein VR200, der im MyKobold-Konto eingerichtet ist.

1. Installiere das [Release-Paket v0.1.0](https://github.com/ToSchu41/ioBroker.myKobold/releases/download/v0.1.0/iobroker.mykobold-0.1.0.tgz) auf dem ioBroker-Host direkt per HTTPS. Der zweite Parameter ist der Adaptername in Kleinbuchstaben.

   ```sh
   iobroker url "https://github.com/ToSchu41/ioBroker.myKobold/releases/download/v0.1.0/iobroker.mykobold-0.1.0.tgz" mykobold
   ```

   Für die Installation direkt aus dem Git-Tag gib die Adapter-ID als zweiten Parameter an. So verwendet ioBroker auf Linux den Paketnamen in Kleinbuchstaben.

   ```sh
   iobroker url "https://github.com/ToSchu41/ioBroker.myKobold#v0.1.0" mykobold
   ```

   Für eine Installation aus einer lokalen Datei lade das Paket auf den Host und ersetze die URL durch den absoluten Dateipfad.

2. Lege eine Instanz an, falls noch keine existiert.

   ```sh
   iobroker add mykobold
   ```

3. Aktiviere die Instanz unter **Instanzen**. Öffne ihre Einstellungen. Wenn du das Abrufintervall änderst, speichere es vor der Kopplung.
4. Gib die MyKobold-E-Mail-Adresse ein und klicke **Code anfordern**. Gib den zugeschickten Einmalcode ein und klicke **Geräte verbinden**. Die Instanz lädt ihre Konfiguration automatisch neu. Die Geräteschlüssel werden verschlüsselt in der Instanzkonfiguration gespeichert.
5. Die Roboter erscheinen unter **Objekte → mykobold → 0 → robots**. `info.connection` zeigt an, ob mindestens ein Roboter erreichbar ist. Wenn sich die Gerätezuordnung ändert oder Schlüssel ungültig werden, wiederhole die Kopplung.

## Datenpunkte

Die Datenpunkte pro Roboter liegen unter `mykobold.0.robots.<Seriennummer>`. Der Adapter fragt den Status standardmäßig alle 60 Sekunden ab.

| Datenpunkte | Verwendung |
| --- | --- |
| `start`, `pause`, `resume`, `stop`, `dock`, `locate`, `spot` | `true` mit `ack=false` schreiben. `start` setzt eine pausierte Reinigung fort, `dock` pausiert bei Bedarf zuerst. |
| `battery`, `charging`, `docked`, `activity`, `online` | Akku in Prozent, Ladezustand, Basis, Aktivität und Erreichbarkeit. Bei einem Ausfall bleiben die zuletzt gemeldeten Messwerte erhalten. |
| `error`, `alert`, `lastCommandError` | Vom Roboter gemeldeter Fehler und Hinweis sowie Rückmeldung zum letzten Steuerbefehl. |
| `model`, `firmware` | Geräteinformationen, sofern die Cloud sie im Status liefert. |
| `schedule` | Vorhandenen Reinigungszeitplan mit `true` aktivieren oder mit `false` deaktivieren. |
| `custom` | Parameter für eine Reinigung als JSON-String mit `ack=false` schreiben. |

Eco-Reinigung im ioBroker-JavaScript-Adapter starten. Ersetze `SERIENNUMMER` durch den Objektpfad deines Roboters.

```js
setState('mykobold.0.robots.SERIENNUMMER.custom',
    JSON.stringify({ mode: 1, navigation: 1, category: 2 }), false);
```

`mode` wählt Eco (1) oder Turbo (2), `navigation` die Navigation (1 normal, 2 vorsichtig, 3 gründlich), `category` die Reinigung ohne gespeicherte Karte (2) oder mit Karte (4). Ohne Angabe verwendet der Adapter Turbo, normale Navigation und Kategorie 2. Die Firmware bestimmt, welche Parameter verarbeitet werden. `zone` akzeptiert bei Kategorie 4 den vollständigen Zonennamen, sofern der Roboter diese Funktion meldet und die Cloud den Bereich liefert. Kartenbilder und Bearbeitung von Zeitplänen sind außerhalb des Funktionsumfangs.

Getestet mit simulierten ioBroker- und MyKobold-Antworten. Die Anmeldung und Gerätesteuerung wurden mit keinem echten MyKobold-Konto und keinem physischen VR200 geprüft.
