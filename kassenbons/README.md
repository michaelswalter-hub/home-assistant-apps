# Kassenbons

Wertet die Kassenbons aus deinen Mails aus (EDEKA, REWE eBon): Ausgaben pro Monat und Woche,
Warengruppen, Produkte und Preisentwicklung. Eigene Seite „Kassenbons“ in der Seitenleiste.

## Voraussetzungen
- **Mail-Sortierer ab Version 0.7.0** – über ihn holt die App die Bons aus dem ganzen Postfach.
  Ein zweites Mail-Passwort ist nicht nötig.
- **Claude-API-Schlüssel** – Claude zerlegt jeden Bon einmal in Artikel, Preise und Warengruppen
  (Claude Haiku 5.5, unter 0,1 Cent pro Bon).

## Konfiguration
```yaml
anthropic_api_key: sk-ant-...      # derselbe Schlüssel wie beim Mail-Sortierer geht
claude_model: claude-haiku-5-5
laeden:                            # Absender, nach denen gesucht wird
  - edeka
  - rewe
mail_sorter_url: http://1a52d194-mail-sorter:8099
sync_stunden: 6                    # wie oft nach neuen Bons gesucht wird
```

## Bedienung
- **Übersicht:** Ausgaben dieses Monats mit Vergleich zum Vormonat, Verlauf nach Monaten oder Wochen
- **Warengruppen:** wofür das Geld ausgegeben wird; Tippen zeigt die Produkte der Gruppe
- **Produkte:** was du wie oft kaufst und wie sich der Preis entwickelt hat; Tippen zeigt den Preisverlauf
- **Bons:** jeder Einkauf mit allen Positionen; ⚠ markiert Bons, bei denen die Summe nicht aufgeht
- **📷 Bon:** Papierbons fotografieren (z. B. Aldi, Lidl, dm) und senden. Die KI liest sie im Hintergrund; im **Eingang** prüfst du sie später und übernimmst sie mit OK. Lange Bons in mehreren Fotos von oben nach unten aufnehmen. Ein Link auf die App mit `?foto=1` öffnet direkt die Aufnahme – z. B. als iPhone-Kurzbefehl `homeassistant://navigate/1a52d194_kassenbons?foto=1`
- Die **Warengruppe** eines Produkts änderst du mit einem Tipp auf die Pille – sie gilt für alle Käufe

Beim ersten Start liest die App alle Bons ein; das dauert je nach Anzahl eine Weile.
