# Changelog

## 0.7.2

- Aus Dashboard oder iPhone-Kurzbefehl geöffnet (`?zurueck=…`, `?foto=1`, `?kiosk=1`): Seite im Kiosk-Modus ohne Kopfzeile und Seitenleiste von Home Assistant
- Zurück-Knopf nutzt die Navigations-Schnittstelle von Home Assistant

## 0.7.1

- Push-Nachricht zu einer einzelnen Mail öffnet direkt diese Mail; Sammel- und Zusammenfassungs-Nachrichten öffnen die Mail-Liste
- „An Paperless“ gibt es jetzt bei jeder Mail: ohne PDF-Anhang geht die Mail selbst (.eml) in den Paperless-Eingang, Paperless macht daraus mit Tika/Gotenberg ein PDF
- Dateien landen erst vollständig im Eingang (temporärer Name, dann umbenennen)

## 0.7.0

- Beleg-Schnittstelle für die Kassenbon-App: Bons mit PDF im ganzen Postfach finden und abrufen
- Sicherer: Die API antwortet nur noch über Home-Assistant-Ingress; andere Apps nur für Belege und nur mit Schlüssel (`/share/mail_sorter/belege_token`)

## 0.6.0

- Push-Nachrichten bei neuen Mails: pro Kategorie einstellbar (Standard: Rechnung, Versand, Termin & Frist),
  außerdem immer bei wichtigen Kontakten und sehr dringenden Mails (z. B. Fehlermeldungen)
- Bis zu 3 Mails einzeln, mehr als Sammelnachricht; Tippen öffnet die App
- Zusammenfassung morgens und abends (`summary_times`, Standard 07:00 und 19:00)
- Test-Nachricht und „Zusammenfassung jetzt senden“ unter ⚙
- Sortierung und Konto-Filter werden gemerkt

## 0.5.2

- „‹ Zurück“-Knopf, wenn die App aus einem Dashboard geöffnet wird (Link mit `?zurueck=/pfad`)

## 0.5.1

- Neuer Schalter pro Kategorie „Fristen beachten“ (aus bei Werbung, Newsletter, Systemmeldungen)
- Fristen aus diesen Kategorien erscheinen nicht mehr an der Mail, bei „Nächste Frist“ oder in der Fristen-Liste
- Claude setzt für Rabatt- und Angebotsaktionen keine Frist mehr
- Gelesene Mails werden blasser angezeigt, ungelesene haben einen blauen Punkt

## 0.5.0

- Kategorien in der App anpassen (✎ Anpassen): Name, Farbe, Reihenfolge, Wichtigkeit, Beschreibung für Claude
- Eigene Kategorien anlegen und löschen; „Alle Mails neu einsortieren“
- „Automatisch gelesen“ jetzt pro Kategorie in der App (die Option `auto_read` dient nur noch als Startwert)
- Neue Startansicht „Meine Auswahl“: nur ausgewählte Kategorien plus alle mit ⭐
- Dashboard-Sensor liefert Namen und Farben der Kategorien mit

## 0.4.2

- Kategorie-Pillen in der Farbe ihrer Kategorie
- Schalter „Gelesene anzeigen“ statt „Nur ungelesen“; die Einstellung wird gemerkt

## 0.4.1

- Leerer schwarzer Balken (ausgeblendete Meldung) unten entfernt
- Liste nutzt die volle Breite, bündig mit der Kopfzeile

## 0.4.0

- Neue Kategorie „Systemmeldungen“ (Backups, Monitoring, Updates, Geräte, Server)
- Systemmeldungen werden automatisch gelesen – außer sie melden einen Fehler
- Automatisches Lesen lässt wichtige Mails (Wichtigkeit ab 60) generell ungelesen
- Bisher als „Sonstiges“ eingeordnete Mails werden einmal neu sortiert

## 0.3.0

- Werbung und Newsletter werden automatisch als gelesen markiert (auch in Gmail)
- Einstellbar über `auto_read` in der Konfiguration; mit ⭐ markierte Mails bleiben ungelesen
- Automatisches Lesen zählt nicht als „geöffnet“ und verfälscht das Lernen nicht

## 0.2.0

- Jede Mail hat Schnell-Knöpfe: ⭐ Wichtig, Werbung, Kategorie, Gelesen, Archiv
- Kategorie-Auswahl als große Knöpfe, mit „Rückgängig“
- Mehrfachauswahl (☑ oder lange drücken) für Wichtig, Werbung, Kategorie, Gelesen, Archiv, Löschen
- ⭐ setzt den Stern auch in Gmail; Sterne in Gmail werden übernommen und gelernt
- Filter „⭐ Wichtig“, wichtige Mails stehen immer oben
- Einsortieren mit Claude robuster (festes Antwortformat), unsortierte Mails werden nachgeholt
- Dashboard-Sensoren direkt über die Home-Assistant-API statt MQTT

## 0.1.1

- Installation repariert: leere Vorbelegung der Konten war für Home Assistant ungültig

## 0.1.0

- Mehrere Postfächer per IMAP (Gmail, GMX, Web.de, T-Online, eigenes IMAP)
- Einsortieren mit Claude Haiku 5.5: Kategorie, Wichtigkeit, Frist und Kurz-Zusammenfassung
- Lernen aus Lesen, Antworten, Gesendet-Ordner, Wegräumen und Korrekturen
- Eigene Seite in der Seitenleiste mit Suche, Filtern, Archivieren, Papierkorb, Verschieben
- Rechnungs-PDFs automatisch an Paperless-ngx
- Dashboard-Sensoren
