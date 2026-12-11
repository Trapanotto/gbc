# TrapanottoGBC

Game-Boy- und Game-Boy-Color-Emulator in reinem JavaScript (ES-Module, kein Build-Schritt).

## Starten

Den Ordner über einen lokalen Webserver ausliefern (z. B. VS Code Live Server) und `index.html` öffnen.
ROMs sind nicht Teil des Repos: über „Load ROM“ eine eigene `.gb`/`.gbc`-Datei laden oder die Dateien
aus der Spieleliste in `index.html` neben die `index.html` legen.

Steuerung: Pfeiltasten, Y/X = B/A, Enter = Start, Shift = Select, Num 0 = Turbo. Gamepads werden erkannt.

## Aufbau

| Datei | Inhalt |
|---|---|
| `js/cpu.js` | SM83-CPU |
| `js/mmu.js` | Speicher, MBC1/2/3/5, Echtzeituhr, Batterie-RAM |
| `js/ppu.js` | Grafik (Zeilenrenderer mit Nachziehen bei Registeränderungen in der Zeile) |
| `js/apu.js`, `js/audio-worklet.js` | Ton, Ausgabe über AudioWorklet |
| `js/io.js` | Joypad, Gamepad, Timer, serielle Schnittstelle |
| `js/sgb.js` | Super-Game-Boy-Pakete (teilweise) |
| `js/main.js`, `js/storage.js` | Hauptschleife, Oberfläche, Savestates (IndexedDB) |

## Tests

```
npm test
```

Die Genauigkeitstests mit den Blargg- und Mooneye-Test-ROMs laufen nur, wenn die ROMs vorhanden sind:

```
node tools/fetch-test-roms.mjs
```

`tests/rom-baseline.json` hält fest, welche Test-ROMs bestehen (aktuell 84 von 151); ein Rückschritt lässt
`npm test` fehlschlagen. Nach Verbesserungen: `UPDATE_ROM_BASELINE=1 node --test tests/roms.test.mjs`.

`docs.html` ist eine lokale Kopie der Pan Docs als Hardware-Referenz.
