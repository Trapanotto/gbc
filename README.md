# TrapanottoGBC

Game-Boy- und Game-Boy-Color-Emulator in reinem JavaScript (ES-Module, kein Build-Schritt).

## Starten

`index.html` per Doppelklick öffnen – ein Webserver ist nicht nötig. Ohne Server lädt die Seite das
Bündel `gbc.bundle.js`. ROMs kommen über „Load ROM“ oder per Drag & Drop auf die Seite; zuletzt geladene
ROMs stehen unter RECENT.

Mit lokalem Webserver (`npm start`, dann http://localhost:8080, oder z. B. VS Code Live Server) werden die Module aus `js/` direkt geladen. ROMs sind nicht Teil des Repos.

Nach Änderungen an `js/*.js` das Bündel neu bauen: `npm run build` (ein Test prüft, dass es aktuell ist).

Steuerung: Pfeiltasten, Y/X = B/A, Enter = Start, Shift = Select, Num 0 = Turbo, Rücktaste halten = Rückspulen,
P = Pause, F5/F7 = Schnellspeichern/-laden, F8 = nächster Speicherplatz, F = Vollbild, M = stumm. Gamepads werden
erkannt. Alle Tasten lassen sich unter SETTINGS neu belegen; dort finden sich auch Lautstärke, Skalierung,
vier Savestate-Plätze pro Spiel und die zuletzt geladenen ROMs. Über http(s) ist die Seite als PWA installierbar
und läuft offline.

Weitere Funktionen:

- **Super Game Boy:** Paletten, Attribute und Rahmen für Spiele mit SGB-Unterstützung (abschaltbar unter SETTINGS);
  wahlweise als eigenes Gerätemodell Super Game Boy oder Super Game Boy 2 (Startwerte, kein Startton, SGB 1 mit
  dem um 2,4 % schnelleren Takt). Befehle, die einen SNES-Prozessor brauchen, und SNES-Ton fehlen.
- **Farben:** CGB-Farbkorrektur (aus / CGB-LCD / GBA) und mehrere DMG-Paletten.
- **Link-Kabel (LINK):** zwei Fenster im selben Browser oder zwei Geräte über WebRTC. Ohne Server werden dafür
  ein Angebots- und ein Antwort-Code von Hand ausgetauscht; ein STUN-Server wird nur kontaktiert, wenn man es ankreuzt.
- **Cheats (CHEATS):** Game-Genie- und GameShark-Codes, pro Spiel im Browser gespeichert.
- **Screenshot (F2):** aktuelles Bild als PNG in Originalauflösung.
- **Batterie-Spielstand:** unter SETTINGS als `.sav` exportieren und importieren, mit Echtzeituhr im üblichen Anhang.
- **Game Boy Printer (PRINTER):** nimmt Ausdrucke entgegen und speichert sie als PNG.
- **Boot-ROM:** eigenes DMG- oder CGB-Boot-ROM unter SETTINGS laden (keines liegt bei); dann startet die Maschine im Einschaltzustand.
- **Weitere Hardware:** MBC6, TAMA5, MBC30, Rumble, Infrarot (über die Link-Verbindung), Game Boy Advance als Gerätemodell (Ton ohne
  Analogwandler, gesperrtes Wave-RAM, GBA-Farbkurve, kein Infrarot).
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

`tests/rom-baseline.json` hält fest, welche Test-ROMs bestehen (aktuell 6274 von 6274 Fällen, 55 weitere sind als nicht anwendbar ausgeschlossen; die Lücken liegen vor allem beim PPU-/STAT-Timing, beim Geschwindigkeitswechsel und bei HALT mit Bild-Interrupts); ein Rückschritt lässt
`npm test` fehlschlagen. Nach Verbesserungen: `UPDATE_ROM_BASELINE=1 node --test tests/roms.test.mjs`.

`node tools/rom-report.mjs` führt die ROM-Suite einmal aus (etwa 20 Sekunden) und zeigt die offenen Fälle nach
Gruppen. `node tools/rom-report.mjs --list gambatte/dma` listet die einzelnen offenen Fälle einer Gruppe (Präfix);
eine Ausgabedatei lässt sich als zweites Argument angeben.

Zwei Sonderfälle: Die blargg-ROM `oam_bug/7-timing_effect` spiegelt ihre gesamte Textausgabe ins Cartridge-RAM und
läuft dabei über dessen Ende hinaus in den eigenen Code, sodass sie sich selbst zerstört. `tests/oam-bug-timing.test.mjs`
schaltet deshalb den Textspiegel in einer temporären Kopie der ROM ab und prüft die CRC der ausgegebenen OAM-Dumps.
Der scxly-Vergleich für CGB (`scribbltests/scxly`) erfolgt nach Schattierung: Die grün eingefärbte CGB-Referenz wird
auf die beiden Schattierungen des DMG-Bildes abgebildet.

## Genauigkeit

Ziel ist das Verhalten der echten Hardware, soweit es sich aus Test-ROMs und Quellen belegen lässt. Die
Abschnitte beschreiben, was modelliert ist; die Werte, die noch an Test-ROMs angepasst sind, stehen am Ende.

### Takt und CPU

Die CPU arbeitet im M-Zyklus-Raster mit festen T-Zyklus-Positionen für Lesen, Schreiben und die Interrupt-Abfrage
(IF und IE werden am Ende von T4 des Opcode-Fetch gelesen). Die PPU wird in T-Zyklen getaktet, im CGB-Doppeltempo
mit halben Punkten. Timer, serielle Schnittstelle und APU hängen am 16-Bit-Systemzähler.

### Zeitachse der PPU

Jede sichtbare Zeile beginnt mit ihrem Mode-2-Interrupt. Daran hängen LY, die STAT-Anforderungen, die OAM-Abtastung
(40 Einträge zu je 2 Punkten), der Beginn von Mode 3 und das Ende von Mode 0, bei dem die HBlank-DMA angefordert
wird. Die Zeitachse folgt SameBoy. Die Länge von Mode 3 ist keine Formel: Sie ergibt sich aus einem punktgenauen
Modell von BG- und Fenster-Fetcher, Pixel-FIFO und Objektnachladen. Schreibzugriffe auf Register, die Fetcher
oder Pixelmischer lesen, wirken an einer registerabhängigen T-Zyklus-Phase. Die Phasen stammen aus SameBoys
Konflikttabellen; einige davon sind angepasst (siehe unten).

### HALT und Interrupts

Das Aufwachen aus HALT kostet auf dem CGB immer einen M-Zyklus mehr als das Erkennen einer Anforderung außerhalb
von HALT. Auf dem DMG gilt das nur in der ersten HALT-M-Zyklus oder wenn die Anforderung in den letzten zwei
T-Zyklen vor der Abtastung entstand. Timer, serielle Schnittstelle und Joypad setzen IF an der M-Zyklus-Kante.
Der Interrupt-Dispatch dauert fünf M-Zyklen (zwei Leerzyklen, dann PC high und PC low auf den Stack, dann der
Sprung). Trifft der HALT-Bug auf einen Dispatch, wird die Adresse des HALT selbst gespeichert.

### Geschwindigkeitswechsel (CGB)

Nach STOP wartet die CPU 0x20000 + 4 T-Zyklen in HALT, gezählt ab dem Operanden-M-Zyklus von STOP. Der Timer läuft
dabei weiter. Eine Anforderung beendet das Warten wie bei HALT. Während des Wechsels sind je nach Phase VRAM- und
OAM-Zugriffe gesperrt.

### HDMA, HALT und OAM-DMA

Eine HBlank-DMA hält die CPU während jedes Kopierblocks an. HALT übernimmt die HBlank-DMA-Leitung eine M-Zyklus
nach dem Opcode-Fetch: Eine Anforderung bis dahin zählt noch als vor HALT. Eine Anforderung während eines Kopierblocks
geht in einem festen Fenster verloren (angepasst, siehe unten). Die OAM-DMA pausiert während HALT.

### APU

Die APU ist nach SameBoy aufgebaut (2-MHz-Takt, Sweep, Rauschkanal, Wave-RAM, Frame-Sequencer) und auf dessen
Taktgitter abgestimmt. Einige Startwerte nach dem Boot-ROM sind angepasst (siehe unten).

### Noch angepasste Werte

Diese Werte sind an Test-ROMs gemessen und nicht aus dokumentiertem Hardwareverhalten hergeleitet. Im Code sind sie
mit `FITTED` markiert; alle übrigen Zeitwerte tragen im Kommentar ihre Herleitung aus SameBoy oder Gambatte.

| Stelle | Datei | Bedeutung |
|---|---|---|
| `PIPE_WP` / `SCROLL_LEAD` = 1 | `js/ppu.js` | Schreibzugriffe auf Scroll- und Fetcher-Register wirken einen Bildpunkt vor Gambattes Zeitpunkt; offen ist, in welchem Bildpunkt die Kacheldaten gelesen werden |
| `wyLag` = 1 (nur DMG) | `js/ppu.js` | WY-Vergleich beim Fensterstart einen Bildpunkt später als auf dem CGB |
| `SGB_BOOT` Grundwert `$DD74` | `js/sgb.js` | DIV-Zähler bei der Übergabe des SGB-Boot-ROMs; die Abhängigkeit vom Modul-Header ist hergeleitet, der Grundwert gemessen (`$DD74` bis `$DD77` bestehen) |

Schwächer belegt als der Rest: der Beginn von Mode 3 nach dem Einschalten des LCD auf dem CGB (übernimmt den
DMG-Wert 79, weil die Quellen keinen Modellunterschied kennen; Gambattes eigener Wert liegt um eins daneben) und
der CGB-Zustand von Tonkanal 1 bei der Boot-Übergabe (nur aus Gambatte, ohne Gegenrechnung am Boot-ROM-Ablauf).
### Stand der Tests

Stand: 6274 von 6274 gezählten Fällen bestanden, auf den Modellen DMG, CGB (Revision C, D, E), AGB, SGB und SGB2.
55 Fälle sind ausgeschlossen und nicht gezählt; der Testlauf nennt zu jedem den Grund:

- 44 betreffen Geräte, die nicht nachgebildet sind (MGB, DMG-CPU 0, CGB-CPU 0 und B), oder ROMs, die ihr Ergebnis
  nicht selbst prüfen.
- 8 Gambatte-Fälle `dmgpalette_during_m3` (Referenz „dmg08"): Bei einem Palettenwechsel mitten in der Zeile zeigt
  dieses Gerät sofort den neuen Wert, die Referenzgeräte von Mealybug und AGE die Mischung aus altem und neuem
  Wert. Bei nachweislich gleichem Zustand kann nur eines von beiden gelten; der Emulator folgt Mealybug, AGE und
  SameBoy.
- 2 GBMicrotest-Fälle (`stat_write_glitch_l154_d`, `halt_op_dupe_delay`), deren erwarteter Wert dem eigenen
  Quelltext des Tests widerspricht.
- 1 AGE-Fall (`oam-write-dmgC`), dessen Ergebnis davon abhängt, wann das LCD zuletzt abgeschaltet wurde.

Eine Besonderheit: 13 Gambatte-Bilder `_gba.png` unter `dmgpalette_during_m3` stammen von 2007 und sind älter als
die heutigen ROMs, in denen alle BGP-Werte komplementiert wurden. Sie werden deshalb gegen das invertierte
Referenzbild verglichen; die ROMs von 2007 ergeben die Bilder unverändert. Gambattes eigener Testlauf nutzt diese
Bilder nicht.

Der optionale schnelle Renderer (`ROM_ACCURACY=fast`) besteht 6205 der 6274 Fälle.
`node tools/bench.mjs` misst die Geschwindigkeit.
## Quellen

Der Code ist eigenständig geschrieben. Als Vorlage für Hardwareverhalten dienten die Pan Docs und der Quelltext
anderer Emulatoren: Teile der APU (2-MHz-Takt, Sweep, Rauschen, Wave-RAM) und die Schreibphasen der PPU-Register
sind nach SameBoy (Lior Halphon, MIT-Lizenz) nachgebaut, MBC6 und TAMA5 nach dem Verhalten von mGBA (MPL 2.0),
die Prüfregeln der Gambatte-Tests nach deren Testrunner (GPL 2).

`docs.html` ist eine lokale Kopie der Pan Docs als Hardware-Referenz.
