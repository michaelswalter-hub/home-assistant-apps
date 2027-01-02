# Changelog

## 0.10.0

- Apple Pay: Zahlungen kommen über eine Wallet-Automation in der Kurzbefehle-App (Ereignis `kassenbons_zahlung` über die Home-Assistant-App) automatisch in den Eingang; Anleitung im Reiter „Eingang“
- Die KI macht aus dem Händlernamen der Bank einen lesbaren Laden, erkennt den Ort und schlägt eine Warengruppe vor; bei späteren Zahlungen im selben Laden gilt deine Wahl
- OK übernimmt die Zahlung als Ausgabe mit einer Position; Laden und Warengruppe lassen sich vorher ändern
- Kein doppeltes Zählen: Zahlungen werden mit Bons gleichen Betrags vom selben Tag verbunden (Foto oder Mail); ein schon übernommener Apple-Pay-Eintrag wird durch den echten Bon ersetzt
- Bei Läden mit Bon per Mail (z. B. EDEKA, REWE) wartet die Zahlung bis zu 2 Tage auf den Mail-Bon, bevor sie im Eingang zählt
- Bon-Details zeigen „Mit Apple Pay bezahlt“

## 0.9.1

- Bon-Details: Ort mit kleiner Karte (OpenStreetMap) und Knopf „In Karten öffnen“, der den Laden in Apple Karten sucht
- Reise: Karte mit allen Belegen der Reise

## 0.9.0

- Ort, Land und ungefähre Koordinaten für jeden Bon: die KI liest sie von neuen Bons, für alle bisherigen werden sie einmalig aus der Adresse ergänzt
- Reisen: Bons mehr als 60 km von zu Hause werden automatisch zu Reisen zusammengefasst (bis 3 Tage Lücke); Name änderbar, z. B. auf den Urlaubsort
- Reiter „Bons“: Suche über alle Zeiträume nach Laden, Adresse, Ort, Land, Reisename, Artikel und Produktgruppe (z. B. „Pizza Italien“, „Ziano“); gefundene Artikel werden angezeigt
- Reise-Ansicht: Zeitraum, Summe, Ausgaben je Ort und je Kategorie, alle Belege; Länderflaggen an den Bons

## 0.8.1

- Dunkler Stil wie das Michael-Dashboard (immer dunkel, gleiche Hintergrundfarben)
- Preisentwicklung der Produktgruppen robust gerechnet: Preisniveau je Monat gegenüber dem üblichen Preis jedes Produkts (Median), Ausreißer durch andere Packungen unter gleichem Namen werden ignoriert, keine Verkettung mehr (vorher unplausible Werte wie −86 % oder +790 %)
- „In 12 Monaten“ vergleicht die letzten 4 Monate mit denselben Monaten ein Jahr davor; ohne genug Daten wird die Änderung seit Beginn gezeigt

## 0.8.0

- Produktgruppen über Marken und Läden hinweg (z. B. „Milch“, „Bananen“, „Kaffee“): die KI ordnet alle Produkte zu, auch rückwirkend und künftig nach jedem Abgleich
- Reiter „Produkte“: Umschalter Produkte / Produktgruppen mit Preisänderung der letzten 12 Monate
- Produktgruppe: Preisindex (verkettet, 100 = erster Monat) – unabhängig von Marke und Packungsgröße –, Ausgaben und alle Produkte der Gruppe
- Produktgruppe eines Produkts lässt sich ändern (wird nicht mehr überschrieben)
- Links mit `?tab=…` und `?bon=<id>` öffnen einen Reiter bzw. einen Bon direkt

## 0.7.1

- Produkte unter „Sonstiges“ werden einmalig von der KI in die neuen Warengruppen einsortiert (z. B. Bleifrei 95 → Kraftstoff); selbst zugeordnete Produkte bleiben unverändert
- Endpunkt `POST /api/sonstiges/einsortieren` zum erneuten Einsortieren
- Liter-Mengen werden als „l“ statt „Stück“ angezeigt

## 0.7.0

- Oberkategorien: Lebensmittel, Drogerie, Gesundheit, Haushalt, Tanken & Auto, Mode, Baumarkt & Garten, Elektronik, Freizeit, Gastronomie, Tier, Sonstiges
- Neue Warengruppen: Kraftstoff, Auto & Zubehör, Apotheke & Gesundheit, Kleidung & Schuhe, Baumarkt & Garten, Elektronik, Bücher, Spiel & Freizeit, Restaurant & Café
- Übersicht: Umschalter Kategorien / Warengruppen (wird gemerkt); Tipp auf eine Kategorie öffnet sie im Reiter „Gruppen“ für denselben Monat
- Reiter „Gruppen“: Kategorien mit ihren Warengruppen darunter
- Auswahl der Warengruppe nach Kategorien gegliedert
- Sensor: neues Attribut `kategorien`, Verlauf nach Kategorien

## 0.6.2

- Eingang als eigener Reiter (mit Anzahl), immer erreichbar – auch wenn er leer ist; `?eingang=1` öffnet ihn direkt
- Foto im Eingang antippen zeigt es groß
- Nicht erkannte Fotos: die KI nennt den Grund; Bons von Bäcker, Drogerie, Tankstelle, Baumarkt oder Restaurant gelten als Kassenbon
- Reiter passen aufs Handy („Gruppen“ statt „Warengruppen“)

## 0.6.1

- Aus Dashboard oder iPhone-Kurzbefehl geöffnet (`?zurueck=…`, `?foto=1`, `?kiosk=1`): Seite im Kiosk-Modus ohne Kopfzeile und Seitenleiste von Home Assistant
- Zurück-Knopf nutzt die Navigations-Schnittstelle von Home Assistant

## 0.6.0

- Foto-Bons über einen Eingang: Foto machen, „Senden“ – fertig. Der Bon wird im Hintergrund gelesen und wartet im Eingang
- Eingang (Leiste oben, wenn Belege warten): Vorschau, Laden, Datum, Summe und Summen-Abgleich; „OK“ übernimmt einen Bon direkt, Antippen öffnet ihn zum Prüfen und Korrigieren, „Später“ lässt ihn liegen
- Belege bleiben im Eingang, bis du sie übernimmst oder verwirfst; nicht lesbare Fotos lassen sich neu lesen
- Sensor `sensor.kassenbons_monat` meldet `eingang` und `eingang_bereit`
- Schnellaufnahme `?foto=1`: „Fertig“ springt zurück, wenn ein Rücksprung angegeben ist

## 0.5.3

- Produkt-Ansicht: Kaufliste mit Preis je Stück (fett) und Gesamtpreis, Kacheln mit Ø-Preis je Stück
- Produktliste: aktueller Preis mit Einheit (€/Stk, €/kg)

## 0.5.2

- Markierung trifft bei mehreren gleichen Artikeln die richtige Zeile (Abgleich über den Zeilenbetrag)
- Bons mit ⚠: doppelt gedruckte Zeilen, die beim Lesen nur einmal übernommen wurden, werden nachgetragen, wenn damit die Summe genau aufgeht
- KI-Anweisung: gleiche Zeilen mehrfach erfassen

## 0.5.1

- Original-Beleg markiert den gewählten Artikel gelb (aus der Kaufliste eines Produkts oder per Tipp auf eine Position im Bon); Mengenzeilen wie „2 x 1,09“ werden mit markiert
- Gilt für Bons aus Mails; fotografierte Bons haben keine Textpositionen

## 0.5.0

- Bon per Foto: Knopf „📷 Bon“ öffnet Kamera oder Galerie, die KI liest Laden, Datum, Artikel und Preise (auch Aldi, Lidl, dm …)
- Vor dem Speichern prüfen und korrigieren: Positionen, Preise, Warengruppen, Summen-Abgleich, Hinweis auf doppelte Bons
- Lange Bons: mehrere Fotos möglich, hohe Fotos werden für die KI in überlappende Teile zerlegt
- Fotos werden als Beleg gespeichert; fotografierte Bons lassen sich wieder löschen
- Beleg-Vorschau und Seite werden nicht mehr im Handy zwischengespeichert (keine alten, leeren Bilder mehr)
- Link mit `?foto=1` öffnet direkt die Aufnahme (für Dashboards)

## 0.4.1

- Beleg-Vorschau zeigt wieder den Text: Schrift (Liberation Mono als Ersatz für Courier) ergänzt, alte leere Vorschaubilder werden neu erzeugt

## 0.4.0

- Sensor `sensor.kassenbons_monat` für Dashboards (Monatssumme, Vergleich, Verlauf, Warengruppen mit Farben, letzte Einkäufe, Top-Produkte)
- „‹ Zurück“-Knopf, wenn die App aus einem Dashboard geöffnet wird (`?zurueck=/pfad`)

## 0.3.0

- Original-Kassenbon als Bild im Popup (Tipp auf einen Kauf oder „Original-Beleg“ beim Bon), PDF zum Herunterladen
- Produktdetail zeigt gewählten Zeitraum und Gesamtzeit nebeneinander; Käufe außerhalb des Zeitraums blass
- Stückzahl zusätzlich zur Zahl der Einkäufe (z. B. „1× gekauft · 2 Stück“)

## 0.2.0

- Ausgaben-Diagramm nach Warengruppen gestapelt (7 größte Gruppen farbig, Rest grau), mit Legende und Aufteilung im Tooltip
- Runde Achsenwerte
- Monat oder Woche antippen: darunter die Aufteilung nach Warengruppen in den Diagrammfarben; Gruppe antippen zeigt deren Produkte im Zeitraum

## 0.1.2

- Zahlungszeilen (EdekaApp, Bar, EC-Karte …) zählen nicht mehr als Rabatt
- Geht die Summe nicht auf, liest Claude den Bon ein zweites Mal mit Hinweis auf die Differenz
- Vorhandene Bons werden einmalig korrigiert bzw. neu eingelesen

## 0.1.1

- Laden kommt aus der Suche (EDEKA statt Betreiber wie „Lehmann Lebensmittel KG“); Betreiber steht bei der Filiale
- Drei Bons gleichzeitig einlesen (etwa dreimal schneller)

## 0.1.0

- Erste Version: Bons über den Mail-Sortierer holen, mit Claude zerlegen
- Auswertung nach Monat/Woche, Warengruppen, Produkten und Preisen
- Warengruppen pro Produkt korrigierbar
