# TrapanottoGBC

Game-Boy- und Game-Boy-Color-Emulator in reinem JavaScript (ES-Module, kein Build-Schritt).

## Starten

`index.html` per Doppelklick öffnen – ein Webserver ist nicht nötig. Ohne Server lädt die Seite das
Bündel `gbc.bundle.js`; ROMs kommen dann über „Load ROM“ oder per Drag & Drop auf die Seite
(die Spieleliste kann ohne Server keine Dateien nachladen).

Mit lokalem Webserver (`npm start`, dann http://localhost:8080, oder z. B. VS Code Live Server) werden die Module aus `js/` direkt geladen und die
Spieleliste funktioniert, wenn die ROM-Dateien neben der `index.html` liegen. ROMs sind nicht Teil des Repos.

Nach Änderungen an `js/*.js` das Bündel neu bauen: `npm run build` (ein Test prüft, dass es aktuell ist).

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

Das Skript lädt außerdem dmg-acid2, cgb-acid2, Mealybug Tearoom, SameSuite und rtc3test (Bildvergleiche
gegen Referenz-Screenshots). `tests/main.test.mjs` prüft die Oberfläche (`js/main.js`) mit einem nachgebauten DOM.

`tests/rom-baseline.json` hält fest, welche Test-ROMs bestehen (aktuell 161 von 283; Blargg und Mooneye
150 von 151, offen sind vor allem Mealybug-PPU-Timing und die SameSuite-APU-Tests); ein Rückschritt lässt
`npm test` fehlschlagen. Nach Verbesserungen: `UPDATE_ROM_BASELINE=1 node --test tests/roms.test.mjs`.

`docs.html` ist eine lokale Kopie der Pan Docs als Hardware-Referenz.
