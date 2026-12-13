# TrapanottoGBC

Game-Boy- und Game-Boy-Color-Emulator in reinem JavaScript (ES-Module, kein Build-Schritt).

## Starten

`index.html` per Doppelklick öffnen – ein Webserver ist nicht nötig. Ohne Server lädt die Seite das
Bündel `gbc.bundle.js`; ROMs kommen dann über „Load ROM“ oder per Drag & Drop auf die Seite
(die Spieleliste kann ohne Server keine Dateien nachladen).

Mit lokalem Webserver (`npm start`, dann http://localhost:8080, oder z. B. VS Code Live Server) werden die Module aus `js/` direkt geladen und die
Spieleliste funktioniert, wenn die ROM-Dateien neben der `index.html` liegen. ROMs sind nicht Teil des Repos.

Nach Änderungen an `js/*.js` das Bündel neu bauen: `npm run build` (ein Test prüft, dass es aktuell ist).

Steuerung: Pfeiltasten, Y/X = B/A, Enter = Start, Shift = Select, Num 0 = Turbo, Rücktaste halten = Rückspulen,
P = Pause, F5/F7 = Schnellspeichern/-laden, F8 = nächster Speicherplatz, F = Vollbild, M = stumm. Gamepads werden
erkannt. Alle Tasten lassen sich unter SETTINGS neu belegen; dort finden sich auch Lautstärke, Skalierung,
vier Savestate-Plätze pro Spiel und die zuletzt geladenen ROMs. Über http(s) ist die Seite als PWA installierbar
und läuft offline.

Weitere Funktionen:

- **Super Game Boy:** Paletten, Attribute und Rahmen für Spiele mit SGB-Unterstützung (abschaltbar unter SETTINGS).
- **Farben:** CGB-Farbkorrektur (aus / CGB-LCD / GBA) und mehrere DMG-Paletten.
- **Link-Kabel (LINK):** zwei Fenster im selben Browser oder zwei Geräte über WebRTC. Ohne Server werden dafür
  ein Angebots- und ein Antwort-Code von Hand ausgetauscht; ein STUN-Server wird nur kontaktiert, wenn man es ankreuzt.
- **Cheats (CHEATS):** Game-Genie- und GameShark-Codes, pro Spiel im Browser gespeichert.
- **Screenshot (F2):** aktuelles Bild als PNG in Originalauflösung.
- **Batterie-Spielstand:** unter SETTINGS als `.sav` exportieren und importieren, mit Echtzeituhr im üblichen Anhang.
- **Game Boy Printer (PRINTER):** nimmt Ausdrucke entgegen und speichert sie als PNG.
- **Boot-ROM:** eigenes DMG- oder CGB-Boot-ROM unter SETTINGS laden (keines liegt bei); dann startet die Maschine im Einschaltzustand.
- **Weitere Hardware:** MBC6, TAMA5, MBC30, Rumble, Infrarot (über die Link-Verbindung), GBA-Startmodus.
- **Debugger (DEBUG):** Disassembler, Einzelschritt (F11), Step over (F10), Step out (Shift+F11), Weiter (F9),
  Breakpoints mit Bedingungen, Watchpoints, Speicher-Editor, Tile-, Map-, Sprite- und Palettenansicht, Trace.

Module mit Neigungssensor (MBC7): Gerät neigen oder I/J/K/L halten. Pocket Camera: nutzt die Webcam, wenn der
Browser sie freigibt, sonst ein Testbild.

## Aufbau

| Datei | Inhalt |
|---|---|
| `js/cpu.js` | SM83-CPU |
| `js/mmu.js` | Speicher, MBC1/2/3/5/6/7, MBC30, HuC1, HuC-3, MMM01, TAMA5, Boot-ROM, Infrarot, Pocket Camera, Echtzeituhr, Batterie-RAM, VRAM-DMA |
| `js/ppu.js` | Grafik: punktgenaues Modell (OAM-Scan, Fetcher, Pixel-FIFO) für jede Zeile; `ppu.accuracy = 'fast'` wählt den alten Zeilenrenderer |
| `js/apu.js`, `js/audio-worklet.js` | Ton, Ausgabe über AudioWorklet |
| `js/io.js` | Joypad, Gamepad, Timer, serielle Schnittstelle |
| `js/sgb.js`, `js/sgb-border.js` | Super Game Boy: Pakete, Paletten, Attribute, Rahmen |
| `js/link.js` | Link-Kabel (BroadcastChannel, WebRTC) |
| `js/printer.js` | Game Boy Printer |
| `js/debugger.js` | Debugger |
| `js/cheats.js` | Game-Genie- und GameShark-Codes |
| `js/main.js`, `js/storage.js` | Hauptschleife, Oberfläche, Savestates (IndexedDB) |
| `js/settings.js`, `js/rewind.js`, `js/recent.js` | Einstellungen und Tastenbelegung, Rückspulen, zuletzt geladene ROMs |
| `sw.js`, `manifest.webmanifest` | PWA / Offline-Betrieb |

## Tests

```
npm test
```

Die Genauigkeitstests mit den Blargg- und Mooneye-Test-ROMs laufen nur, wenn die ROMs vorhanden sind:

```
node tools/fetch-test-roms.mjs
```

Das Skript lädt außerdem dmg-acid2, cgb-acid2, Mealybug Tearoom, SameSuite, rtc3test sowie Gambatte, wilbertpol, GBMicrotest, AGE und weitere Suiten (teils Bildvergleiche
gegen Referenz-Screenshots). `tests/main.test.mjs` prüft die Oberfläche (`js/main.js`) mit einem nachgebauten DOM.

`tests/rom-baseline.json` hält fest, welche Test-ROMs bestehen (aktuell 4301 von 6262 Fällen; die Lücken liegen vor allem beim PPU-/STAT-Timing, bei DMA und beim Geschwindigkeitswechsel); ein Rückschritt lässt
`npm test` fehlschlagen. Nach Verbesserungen: `UPDATE_ROM_BASELINE=1 node --test tests/roms.test.mjs`.

## Genauigkeit

Die CPU arbeitet M-Zyklus-genau mit festgelegten T-Zyklus-Positionen für Lesen, Schreiben und Interrupt-Abfrage.
Die PPU wird in T-Zyklen getaktet (im CGB-Doppeltempo mit halben Punkten); Schreibzugriffe auf PPU-Register
wirken an der registerabhängigen Phase (nach SameBoys Konflikttabellen). Timer, serielle Schnittstelle und APU
hängen am 16-Bit-Systemzähler. Einige Werte sind weiterhin an Test-ROMs angepasst statt hergeleitet; sie sind im
Code mit `FITTED` markiert. `node tools/bench.mjs` misst die Geschwindigkeit.

## Quellen

Der Code ist eigenständig geschrieben. Als Vorlage für Hardwareverhalten dienten die Pan Docs und der Quelltext
anderer Emulatoren: Teile der APU (2-MHz-Takt, Sweep, Rauschen, Wave-RAM) und die Schreibphasen der PPU-Register
sind nach SameBoy (Lior Halphon, MIT-Lizenz) nachgebaut, MBC6 und TAMA5 nach dem Verhalten von mGBA (MPL 2.0),
die Prüfregeln der Gambatte-Tests nach deren Testrunner (GPL 2).

`docs.html` ist eine lokale Kopie der Pan Docs als Hardware-Referenz.
